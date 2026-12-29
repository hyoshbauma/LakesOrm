import { afterEach, beforeEach, expect, test } from "bun:test";
import { LakesPoolCheckCtl } from "../src/database/lakes/ctl/lakes-pool-check";
import { LakesPool } from "../src/database/lakes/pools/lakes-pool";
import { setLakesLogger } from "../src/database/lakes/tools/lakes-logger";
import { lakesOrmCtl } from "../src/database/ctl";
import type { DatabaseProbe } from "../src/database/lakes/interfaces/check";
import { rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const KEY = Buffer.alloc(32, 7).toString("base64");
const saved = { ...process.env };
let lines: string[];

beforeEach(() => {
  lines = [];
  const log = (message: string) => { lines.push(message); };
  setLakesLogger({ info: log, warn: log, error: log });
  process.env.DB_DRIVER = "pgsql";
  process.env.APP_KEY = KEY;
  delete process.env.CONNECTION_LIMIT;
  delete process.env.CONNECTION_WAIT_TIME;
  delete process.env.SSL_MODE;
  delete process.env.SSL_PATH;
  delete process.env.DATABASE_URL;
});

afterEach(() => {
  process.env = { ...saved };
  LakesPool.resetDatabaseConfig();
  setLakesLogger(null);
});

// a probe that answers per host: a DatabaseProbe, or an error to throw
function probeBy(answers: Record<string, Partial<DatabaseProbe> | Error>) {
  const asked: string[] = [];
  const probe = async (url: string) => {
    const host = new URL(url).hostname;
    asked.push(host);
    const answer = answers[host];
    if (answer instanceof Error) throw answer;
    return { database: "shop", user: "app", readOnly: false, version: "17.2", maxConnections: 100, ms: 3, ...answer };
  };
  return { probe, asked };
}

function checker(answers: Record<string, Partial<DatabaseProbe> | Error>) {
  const check = new LakesPoolCheckCtl();
  const { probe, asked } = probeBy(answers);
  check.probe = probe;
  return { check, asked };
}

const status = (results: { status: string; item: string }[], item: string) =>
  results.find((result) => result.item.startsWith(item))?.status;

test("everything set and reachable: every line success, the writes and replicas each connected once", async () => {
  LakesPool.useDatabaseConfig({
    writes: [{ host: "primary", port: 5432, username: "app", password: "s3cr#t", database: "shop" }, { url: "postgres://app:pw@standby:5432/shop" }],
    replicas: [{ url: "postgres://app:pw@replica-1:5432/shop" }],
  });
  const { check, asked } = checker({ "replica-1": { readOnly: true }, standby: {} });

  const results = await check.run();

  expect(asked).toEqual(["primary", "standby", "replica-1"]);
  expect(results.every((result) => result.status !== "fail")).toBe(true);
  expect(status(results, "write database 1 (primary:5432/shop)")).toBe("success");
  expect(status(results, "write database 2")).toBe("success");
  expect(status(results, "replica 1")).toBe("success");
  expect(lines.join("\n")).not.toContain("s3cr");
  expect(lines.join("\n")).not.toContain("pw@");
  expect(lines.at(-1)).toContain("❌ 0 problem(s)");
});

test("a write database that can't be reached, a wrong password and a replica set in part are reported, then the check fails", async () => {
  LakesPool.useDatabaseConfig({
    writes: [{ url: "postgres://app:pw@primary:5432/shop" }],
    replicas: [{ url: "postgres://app:pw@replica-1:5432/shop" }, { host: "replica-2", username: "", database: "shop" }],
  });
  const refused = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
  const wrongPassword = Object.assign(new Error("password authentication failed"), { code: "28P01", severity: "FATAL" });
  const { check } = checker({ primary: refused, "replica-1": wrongPassword });

  await expect(check.run()).rejects.toThrow("2 problem(s) found in the database settings");

  const text = lines.join("\n");
  expect(text).toContain("❌ FAIL   write database 1 (primary:5432/shop)");
  expect(text).toContain("❌ FAIL   replica 1 (replica-1:5432/shop)");
  expect(text).toContain("the user name or password is wrong");
  expect(text).toContain("primary:5432/shop): could not connect to PostgreSQL at primary:5432/shop: the connection was refused (no server listening on that host and port)\n");
  expect(text).toContain("⚠️ WARN   replica 2: replica 2 in ./src/database/lakes/database-config.ts has no username");
});

test("missing settings: no write database, no driver, a bad CONNECTION_LIMIT and APP_KEY", async () => {
  LakesPool.useDatabaseConfig({ writes: [{ host: "", username: "", database: "" }], replicas: [] });
  delete process.env.DB_DRIVER;
  process.env.CONNECTION_LIMIT = "ten";
  process.env.APP_KEY = "short";
  const { check, asked } = checker({});

  await expect(check.run()).rejects.toThrow("4 problem(s)");

  const text = lines.join("\n");
  expect(asked).toEqual([]);
  expect(text).toContain("❌ FAIL   DB_DRIVER");
  expect(text).toContain("❌ FAIL   CONNECTION_LIMIT: CONNECTION_LIMIT must be a whole number");
  expect(text).toContain("❌ FAIL   APP_KEY: APP_KEY must be 32 random bytes");
  expect(text).toContain("⚠️ WARN   write database 1: not set");
  expect(text).toContain("❌ FAIL   writes:");
  expect(text).toContain("✅ SUCCESS  replicas: none: reads go to the write database");
});

test("warnings: a write database in recovery fails, a replica that takes writes, a duplicate and a small max_connections warn, no APP_KEY warns", async () => {
  delete process.env.APP_KEY;
  process.env.CONNECTION_LIMIT = "20";
  LakesPool.useDatabaseConfig({
    writes: [{ url: "postgres://app:pw@primary:5432/shop" }],
    replicas: [{ url: "postgres://app:pw@replica-1:5432/shop" }, { url: "postgres://app:pw@primary:5432/shop" }],
  });
  const { check } = checker({ primary: { readOnly: true }, "replica-1": { readOnly: false, maxConnections: 10 } });

  await expect(check.run()).rejects.toThrow("1 problem(s)");

  const text = lines.join("\n");
  expect(text).toContain("❌ FAIL   write database 1 (primary:5432/shop): connected as app to shop, PostgreSQL 17.2, 3 ms, but it is read-only");
  expect(text).toContain("⚠️ WARN   replica 1 (replica-1:5432/shop): connected as app to shop, PostgreSQL 17.2, 3 ms; it accepts writes");
  expect(text).toContain("⚠️ WARN   replica 2: is the same database as write database 1 (primary:5432/shop)");
  expect(text).toContain("⚠️ WARN   APP_KEY: not set");
});

test("the server allows fewer connections than CONNECTION_LIMIT: a warning", async () => {
  process.env.CONNECTION_LIMIT = "50";
  LakesPool.useDatabaseConfig({ writes: [{ url: "postgres://app:pw@primary:5432/shop" }] });
  const { check } = checker({ primary: { maxConnections: 20 } });

  const results = await check.run();

  expect(status(results, "write database 1")).toBe("warn");
  expect(lines.join("\n")).toContain("the server allows 20 connections, fewer than CONNECTION_LIMIT (50)");
});

test("without database-config.ts: DATABASE_URL is checked and connected to; missing, it fails", async () => {
  LakesPool.useDatabaseConfig(null);
  process.env.DATABASE_URL = "postgres://app:pw@db.local:5432/shop";
  const { check, asked } = checker({});

  const results = await check.run();
  expect(asked).toEqual(["db.local"]);
  expect(status(results, "DATABASE_URL (db.local:5432/shop)")).toBe("success");

  delete process.env.DATABASE_URL;
  lines = [];
  await expect(checker({}).check.run()).rejects.toThrow("1 problem(s)");
  expect(lines.join("\n")).toContain("❌ FAIL   DATABASE_URL: DATABASE_URL is not set");
});

test("a connection test that gets no answer says to check the host and port", async () => {
  LakesPool.useDatabaseConfig({ writes: [{ url: "postgres://app:pw@primary:5432/shop" }] });
  const { check } = checker({ primary: new Error("Connection terminated due to connection timeout") });

  await expect(check.run()).rejects.toThrow("1 problem(s)");
  expect(lines.join("\n")).toContain(`no answer within ${LakesPoolCheckCtl.WAIT_SECONDS} s: check the host and port`);
});

test("lakes database -k runs the check; with -c or -i it is refused", async () => {
  const argv = process.argv;
  let checked = 0;
  const facade = { checkDatabases: async () => { checked++; return []; } };
  const { spyOn } = await import("bun:test");
  const exitSpy = spyOn(process, "exit").mockImplementation((() => undefined) as never);
  const stderr = spyOn(process.stderr, "write").mockImplementation((() => true) as never);
  try {
    process.argv = ["bun", "lakes", "database", "-k"];
    lakesOrmCtl(facade as any);
    for (let i = 0; i < 40 && checked === 0; i++) await Bun.sleep(5);
    expect(checked).toBe(1);

    process.argv = ["bun", "lakes", "database", "-k", "-i"];
    lakesOrmCtl(facade as any);
    await Bun.sleep(20);
    // the real process.exit stops there; the spy lets it go on
    expect(exitSpy).toHaveBeenCalledWith(1);
  } finally {
    process.argv = argv;
    exitSpy.mockRestore();
    stderr.mockRestore();
  }
});

test("the connection test goes through LakesPool: a pool opened with the application's settings and its own wait time, ended after, never the shared one", async () => {
  const { spyOn } = await import("bun:test");
  const { probeDatabase } = await import("../src/database/lakes/ctl/lakes-pool-check");
  process.env.CONNECTION_LIMIT = "7";
  const url = "postgres://app:pw@primary:5432/shop";
  const shared = LakesPool.get(url);
  const calls: string[] = [];
  const client = {
    query: async (sql: string) => { calls.push(sql); return { rows: [{ database: "shop", user: "app", readOnly: false, version: "17.2 (Debian 17.2-1)", maxConnections: 100 }] }; },
    release: () => { calls.push("release"); },
  };
  let settings: any;
  const open = spyOn(LakesPool, "open").mockImplementation(((connectionString: string, driver: string, overrides: any) => {
    settings = { ...LakesPool.settingsFor(connectionString, driver), ...overrides };
    return new LakesPool({ connect: async () => client, end: async () => { calls.push("end"); } } as any, settings);
  }) as any);
  try {
    const probe = await probeDatabase(url, 3);

    expect(settings).toMatchObject({ connectionString: url, driver: "pgsql", size: 7, waitTime: 3 });
    expect(probe).toMatchObject({ database: "shop", user: "app", readOnly: false, version: "17.2", maxConnections: 100 });
    expect(calls.slice(1)).toEqual(["release", "end"]);
    expect(LakesPool.get(url)).toBe(shared);
  } finally {
    open.mockRestore();
  }
});

test("a pool that can't connect gives LakesPool's ConnectionError, and the pool is still ended", async () => {
  const { spyOn } = await import("bun:test");
  const { probeDatabase } = await import("../src/database/lakes/ctl/lakes-pool-check");
  let ended = false;
  const wrongPassword = Object.assign(new Error("password authentication failed"), { code: "28P01", severity: "FATAL" });
  const open = spyOn(LakesPool, "open").mockImplementation(((connectionString: string) =>
    new LakesPool({ connect: async () => { throw wrongPassword; }, end: async () => { ended = true; } } as any, LakesPool.settingsFor(connectionString))) as any);
  try {
    await expect(probeDatabase("postgres://app:pw@primary:5432/shop", 5)).rejects.toThrow("at primary:5432/shop: the user name or password is wrong");
    expect(ended).toBe(true);
  } finally {
    open.mockRestore();
  }
});

test("SSL_MODE: reported when set, not set, or wrong (a failure)", async () => {
  LakesPool.useDatabaseConfig({ writes: [{ url: "postgres://app:pw@primary:5432/shop" }] });
  const { check } = checker({ primary: {} });
  await check.run();
  expect(lines.join("\n")).toContain("✅ SUCCESS  SSL_MODE: not set: the driver's default");

  lines = [];
  process.env.SSL_MODE = "true";
  await check.run();
  expect(lines.join("\n")).toContain("✅ SUCCESS  SSL_MODE: on: connections use SSL/TLS, the certificate is verified");

  lines = [];
  process.env.SSL_MODE = "yes";
  await expect(check.run()).rejects.toThrow("problem(s)");
  expect(lines.join("\n")).toContain("❌ FAIL   SSL_MODE: SSL_MODE must be true or false (it is 'yes')");
});

test("SSL_PATH: reported when the certificate can be read, a failure when it can't", async () => {
  LakesPool.useDatabaseConfig({ writes: [{ url: "postgres://app:pw@primary:5432/shop" }] });
  const { check } = checker({ primary: {} });
  const file = path.join(tmpdir(), `lakes-check-ca-${process.pid}.pem`);
  await writeFile(file, "-----BEGIN CERTIFICATE-----\nMIIBfake\n-----END CERTIFICATE-----\n");
  try {
    process.env.SSL_PATH = file;
    await check.run();
    expect(lines.join("\n")).toContain(`✅ SUCCESS  SSL_PATH: the server's certificate is verified with ${file}`);

    lines = [];
    const missing = file.replace(/\.pem$/, "-missing.pem");
    process.env.SSL_PATH = missing;
    await expect(check.run()).rejects.toThrow("problem(s)");
    expect(lines.join("\n")).toContain(`❌ FAIL   SSL_PATH: SSL_PATH: no certificate file can be read at ${missing}`);
  } finally {
    await rm(file, { force: true });
  }
});

test("the connection test waits CONNECTION_WAIT_TIME when it is shorter than WAIT_SECONDS", async () => {
  process.env.CONNECTION_WAIT_TIME = "2";
  LakesPool.useDatabaseConfig({ writes: [{ url: "postgres://app:pw@primary:5432/shop" }] });
  const check = new LakesPoolCheckCtl();
  const waits: number[] = [];
  check.probe = async (_url, wait) => { waits.push(wait); throw new Error("Connection terminated due to connection timeout"); };

  await expect(check.run()).rejects.toThrow("1 problem(s)");
  expect(waits).toEqual([2]);
  expect(lines.join("\n")).toContain("no answer within 2 s");
});
