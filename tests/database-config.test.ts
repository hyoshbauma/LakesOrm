import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DB } from "../src/database/lakes/models/table";
import { LakesPool, defineDatabaseConfig } from "../src/database/lakes/pools/lakes-pool";
import { DatabaseConfigTemplate } from "../src/database/lakes/templates/database-config.template";
import { LakesCtlService } from "../src/database/lakes/ctl/lakes-ctl.service";
import { MigrationCtl } from "../src/database/lakes/ctl/migration";
import { lakesOrmCtl } from "../src/database/ctl";
import { ConfigurationError, ConnectionError } from "../src/database/lakes/tools/lakes-error";
import { forgetWarnings, setLakesLogger } from "../src/database/lakes/tools/lakes-logger";
import { databaseConfigPath } from "../src/database/lakes/tools/files-location";
import { EnvTemplate } from "../src/database/lakes/templates/env.template";
import { LakesCrypto } from "../src/database/lakes/tools/lakes-crypto";
import { randomBytes } from "node:crypto";

process.env.DB_DRIVER = "pgsql";
const savedUrl = process.env.DATABASE_URL;
process.env.DATABASE_URL = "postgres://app@env-primary:5432/app";

const ENV_PRIMARY = process.env.DATABASE_URL;
const WRITE_1 = "postgres://app:secret@write-1:5432/app";
const WRITE_2 = "postgres://app:secret@write-2:5432/app";
const REPLICA_1 = "postgres://app@replica-1:5432/app";
const REPLICA_2 = "postgres://app@replica-2:5432/app";
const ALL = [ENV_PRIMARY, WRITE_1, WRITE_2, REPLICA_1, REPLICA_2];

interface User { readonly id?: number; email: string; role: string }

const norm = (sql: string) => sql.replace(/\s+/g, " ").trim();
const where = () => log.map((line) => line.split(":")[0]);

let log: string[];
let warnings: string[];

// a fake pg pool that records where each query runs; `down` makes it unreachable
function fakePool(name: string, down?: { code: string }) {
  const fail = () => { throw Object.assign(new Error(`connect ${down!.code}`), { code: down!.code }); };
  return {
    ending: false,
    query: async (sql: string) => {
      if (down) fail();
      log.push(`${name}: ${norm(sql)}`);
      return { rows: [{ id: 1, email: "a@b.c", role: "vip", count: "2", user_id: 1 }], rowCount: 1 };
    },
    connect: async () => {
      if (down) fail();
      return { query: async (sql: string) => { log.push(`${name} client: ${norm(sql)}`); return { rows: [], rowCount: 0 }; }, release: () => {} };
    },
    end: async () => {},
  };
}

// a fake pool registered for `url`, with the connection string a LakesPool.open() pool has
function register(url: string, name: string, down?: { code: string }) {
  LakesPool.set(url, fakePool(name, down));
  Object.defineProperty(LakesPool.get(url)!, "connectionString", { value: url });
}

beforeEach(() => {
  log = [];
  warnings = [];
  setLakesLogger({ info: () => {}, warn: (message: string) => { warnings.push(message); }, error: () => {} } as any);
  register(ENV_PRIMARY, "env-primary");
  register(WRITE_1, "write-1");
  register(WRITE_2, "write-2");
  register(REPLICA_1, "replica-1");
  register(REPLICA_2, "replica-2");
  LakesPool.useDatabaseConfig({ writes: [{ url: WRITE_1 }], replicas: [{ url: REPLICA_1 }, { url: REPLICA_2 }] });
  LakesPool.forgetWrites();
  forgetWarnings();
});

afterEach(() => {
  for (const url of ALL) LakesPool.delete(url);
  LakesPool.forgetWrites();
  LakesPool.resetDatabaseConfig();
  setLakesLogger(null);
});

afterAll(() => {
  if (savedUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = savedUrl;
});

// ---- where queries run ----

test("SELECTs go to the replicas in turn; writes go to the write database, not DATABASE_URL", async () => {
  LakesPool.useDatabaseConfig({ writes: [{ url: WRITE_1 }], replicas: [{ url: REPLICA_1 }, { url: REPLICA_2 }], sticky: false });
  const users = DB.table<User>("users");

  await users.where("role", "vip").execute();
  await users.where("role", "vip").first();
  await users.where("role", "vip").count();
  await users.create({ email: "a@b.c", role: "vip" });
  await users.where("id", 1).update({ role: "admin" });
  await users.where("id", 1).delete();
  await DB.rawQuery("SELECT 1");
  await users.where("role", "vip").get();

  expect(where()).toEqual([
    "replica-1", "replica-2", "replica-1", "write-1", "write-1", "write-1", "write-1", "replica-2",
  ]);
  expect(log[3]).toStartWith("write-1: INSERT INTO users");
});

test("usePrimary() sends a SELECT to the write database", async () => {
  await DB.table<User>("users").selectQuery().usePrimary().where("role", "vip").first();
  await DB.table<User>("users").selectQuery().where("role", "vip").first();

  expect(where()).toEqual(["write-1", "replica-1"]);
});

test("transactions and migrations take their client from the write database; reads inside run on it", async () => {
  await DB.transaction(async () => {
    await DB.table<User>("users").where("role", "vip").execute();
  });
  expect(log).toEqual([
    "write-1 client: BEGIN",
    "write-1 client: SELECT * FROM users WHERE role = $1",
    "write-1 client: COMMIT",
  ]);

  log = [];
  await new MigrationCtl().initialize();
  expect(where().every((target) => target === "write-1")).toBe(true);
});

test("after DB.commit(), reads go back to the replicas (sticky: false; with sticky sessions, the transaction is a write)", async () => {
  LakesPool.useDatabaseConfig({ writes: [{ url: WRITE_1 }], replicas: [{ url: REPLICA_1 }], sticky: false });
  await DB.beginTransaction();
  await DB.table<User>("users").where("role", "vip").execute();
  await DB.commit();
  await DB.table<User>("users").where("role", "vip").execute();

  expect(where()).toEqual(["write-1 client", "write-1 client", "write-1 client", "replica-1"]);
});

test("without replicas, reads go where the writes go; without database-config.ts, everything goes to DATABASE_URL", async () => {
  LakesPool.useDatabaseConfig({ writes: [{ url: WRITE_2 }], replicas: [] });
  await DB.table<User>("users").selectQuery().execute();

  LakesPool.useDatabaseConfig(null);
  await DB.table<User>("users").selectQuery().execute();
  await DB.table<User>("users").create({ email: "a@b.c", role: "vip" });

  expect(where()).toEqual(["write-2", "env-primary", "env-primary"]);
});

test("with database-config.ts, the write database can't be empty: a ConfigurationError says what to set", async () => {
  const empty = `LakesORM: ${databaseConfigPath} has no write database: its writes are empty, or the variables they read are not set. `
    + "Set them in .env (DB_HOST, DB_USERNAME, DB_PASSWORD, DB_DATABASE, or DATABASE_URL with --url), or list the database in writes";

  for (const config of [{}, { writes: [] }, { replicas: [{ url: REPLICA_1 }] }, { writes: [{ host: "", username: undefined, database: "" }, { url: "" }] }]) {
    LakesPool.useDatabaseConfig(config);
    // writes, reads (even with a replica: a read that follows a write needs it), transactions, the pool's settings
    await expect(DB.table<User>("users").create({ email: "a@b.c", role: "vip" })).rejects.toThrow(empty);
    await expect(DB.table<User>("users").selectQuery().execute()).rejects.toBeInstanceOf(ConfigurationError);
    await expect(DB.transaction(async () => {})).rejects.toThrow(empty);
    expect(() => LakesPool.settings()).toThrow(empty);
  }
  // DATABASE_URL is not used in its place
  expect(log).toEqual([]);
});

test("LakesPool.settings() and stats() are those of the write database", () => {
  expect(LakesPool.settings().connectionString).toBe(WRITE_1);
  LakesPool.useDatabaseConfig(null);
  expect(LakesPool.settings().connectionString).toBe(ENV_PRIMARY);
});

// ---- host, port, username, password, database ----

test("a database given by host, port, username, password and database is reached by its URL, percent-encoded", () => {
  const url = LakesPool.toUrl(
    { host: "db.example", port: "6543", username: "app user", password: "p@ss:w/rd#1", database: "shop" }, "writes", 0,
  );
  expect(url).toBe("postgres://app%20user:p%40ss%3Aw%2Frd%231@db.example:6543/shop");
  expect(new URL(url).password).toBe("p%40ss%3Aw%2Frd%231");

  // port 5432 when it is not set; no password; IPv6
  expect(LakesPool.toUrl({ host: "db", port: undefined, username: "app", password: "", database: "shop" }, "writes", 0))
    .toBe("postgres://app@db:5432/shop");
  expect(LakesPool.toUrl({ host: "::1", port: 5433, username: "app", database: "shop" }, "replicas", 0))
    .toBe("postgres://app@[::1]:5433/shop");
});

test("the host form is what queries use", async () => {
  register("postgres://app:secret@db-host:5432/shop", "host-form");
  LakesPool.useDatabaseConfig({ writes: [{ host: "db-host", port: undefined, username: "app", password: "secret", database: "shop" }] });

  await DB.table<User>("users").create({ email: "a@b.c", role: "vip" });
  expect(where()).toEqual(["host-form"]);
  LakesPool.delete("postgres://app:secret@db-host:5432/shop");
});

test("a write database set only in part, or with a wrong port, is a ConfigurationError that names it, at the first query that needs it", async () => {
  defineDatabaseConfig({ writes: [{ host: "db", username: undefined, database: undefined }] });

  await expect(DB.table<User>("users").create({ email: "a@b.c", role: "vip" })).rejects.toThrow(
    `LakesORM: write database 1 in ${databaseConfigPath} has no username, database. Set the variables it reads in .env`
  );
  await expect(DB.table<User>("users").selectQuery().execute()).rejects.toBeInstanceOf(ConfigurationError);

  expect(() => LakesPool.toUrl({ url: undefined }, "replicas", 1)).toThrow(
    `LakesORM: replica 2 in ${databaseConfigPath} has no url.`
  );
  expect(() => LakesPool.toUrl({ host: "db", port: "54x", username: "app", database: "shop" }, "writes", 0)).toThrow(
    "the port of write database 1"
  );
});

test("a write URL that can't be parsed is refused without showing it", async () => {
  defineDatabaseConfig({ writes: [{ url: "postgres://app:s3cret@write:port/app" }] });

  const error = await DB.table<User>("users").create({ email: "a@b.c", role: "vip" }).catch((e) => e);
  expect(error).toBeInstanceOf(ConfigurationError);
  expect(error.message).toContain("write database 1");
  expect(error.message).not.toContain("s3cret");
});

test("a write database whose variables are all empty is left out: the next one is used", async () => {
  defineDatabaseConfig({ writes: [{ host: "", port: "5432", username: undefined, password: "", database: "" }, { url: WRITE_2 }] });
  await DB.table<User>("users").create({ email: "a@b.c", role: "vip" });
  expect(where()).toEqual(["write-2"]);
});

// ---- replicas with empty values ----

test("replicas whose values are empty are left out: all queries go to the write database", async () => {
  defineDatabaseConfig({
    writes: [{ url: WRITE_1 }],
    replicas: [{ host: undefined, port: "5432", username: "", password: "", database: undefined }, { url: undefined }],
  });

  await DB.table<User>("users").selectQuery().execute();
  await DB.table<User>("users").where("role", "vip").first();
  await DB.table<User>("users").create({ email: "a@b.c", role: "vip" });

  expect(where()).toEqual(["write-1", "write-1", "write-1"]);
  expect(warnings).toEqual([]);
});

test("a replica set only in part, or with a wrong port or URL, is left out with one warning that does not show it", async () => {
  defineDatabaseConfig({
    writes: [{ url: WRITE_1 }],
    replicas: [
      { host: "replica-1", username: undefined, database: "app" },
      { url: "postgres://app:s3cret@replica:port/app" },
      { host: "replica-2", port: "54x", username: "app", database: "app" },
      { url: REPLICA_2 },
    ],
  });

  await DB.table<User>("users").selectQuery().execute();
  await DB.table<User>("users").selectQuery().execute();

  expect(where()).toEqual(["replica-2", "replica-2"]);
  expect(warnings).toEqual([
    `LakesORM: replica 1 in ${databaseConfigPath} has no username: reads leave it out`,
    expect.stringContaining(`replica 2 in ${databaseConfigPath} is not a valid URL`),
    expect.stringContaining(`the port of replica 3 in ${databaseConfigPath} must be a whole number`),
  ]);
  expect(warnings.join(" ")).not.toContain("s3cret");

  // with none left, reads go to the write database
  defineDatabaseConfig({ writes: [{ url: WRITE_1 }], replicas: [{ host: "replica-1", username: undefined, database: "app" }] });
  log = [];
  await DB.table<User>("users").selectQuery().execute();
  expect(where()).toEqual(["write-1"]);
});

// ---- sticky sessions ----

test("sticky sessions: a read that follows a write goes to the write database", async () => {
  const users = DB.table<User>("users");

  await users.selectQuery().execute();
  await users.create({ email: "a@b.c", role: "vip" });
  await users.selectQuery().execute();
  await users.where("role", "vip").first();

  expect(where()).toEqual(["replica-1", "write-1", "write-1", "write-1"]);
});

test("reads go back to the replicas stickySeconds after the last write", async () => {
  LakesPool.useDatabaseConfig({ writes: [{ url: WRITE_1 }], replicas: [{ url: REPLICA_1 }], stickySeconds: 0.05 });
  const users = DB.table<User>("users");

  await users.create({ email: "a@b.c", role: "vip" });
  await users.selectQuery().execute();
  await Bun.sleep(80);
  await users.selectQuery().execute();

  expect(where()).toEqual(["write-1", "write-1", "replica-1"]);
  expect(LakesPool.stickySeconds()).toBe(0.05);

  LakesPool.useDatabaseConfig({ stickySeconds: -1 });
  expect(() => LakesPool.stickySeconds()).toThrow("stickySeconds in");
  LakesPool.useDatabaseConfig({});
  expect(LakesPool.stickySeconds()).toBe(10);
  expect(LakesPool.STICKY_SECONDS).toBe(10);
});

test("sticky reads are automatic: no wrapper to call, and every read after a write goes to the write database", async () => {
  const users = DB.table<User>("users");
  // nothing for the application to call: DB.sticky() is gone
  expect((DB as Record<string, unknown>).sticky).toBeUndefined();

  // two concurrent requests: once one has written, the reads of both go to the write database
  let wrote!: () => void;
  const written = new Promise<void>((resolve) => { wrote = resolve; });
  const writer = (async () => {
    await users.selectQuery().execute();
    await users.create({ email: "a@b.c", role: "vip" });
    wrote();
    await users.selectQuery().execute();
  })();
  const reader = (async () => {
    await written;
    await users.selectQuery().execute();
  })();
  await Promise.all([writer, reader]);

  expect(where().sort()).toEqual(["replica-1", "write-1", "write-1", "write-1"]);
});

test("a read or usePrimary() is not a write: it does not make the next reads sticky", async () => {
  await DB.table<User>("users").selectQuery().usePrimary().execute();
  await DB.table<User>("users").selectQuery().execute();
  expect(where()).toEqual(["write-1", "replica-1"]);
});

test("a transaction and DB.rawQuery() count as writes for sticky reads", async () => {
  await DB.transaction(async () => {});
  await DB.table<User>("users").selectQuery().execute();
  LakesPool.forgetWrites();
  await DB.rawQuery("SELECT pg_advisory_unlock_all()");
  await DB.table<User>("users").selectQuery().execute();
  expect(where()).toEqual(["write-1 client", "write-1 client", "write-1", "write-1", "write-1"]);
});

test("sticky: false sends every read to the replicas, also right after a write", async () => {
  LakesPool.useDatabaseConfig({ writes: [{ url: WRITE_1 }], replicas: [{ url: REPLICA_1 }], sticky: false });
  await DB.table<User>("users").create({ email: "a@b.c", role: "vip" });
  await DB.table<User>("users").selectQuery().execute();
  expect(where()).toEqual(["write-1", "replica-1"]);
});

// ---- failover ----

test("a write database that can't be reached gives its place to the next one", async () => {
  register(WRITE_1, "write-1", { code: "ECONNREFUSED" });
  LakesPool.useDatabaseConfig({ writes: [{ url: WRITE_1 }, { url: WRITE_2 }] });

  const error = await DB.table<User>("users").create({ email: "a@b.c", role: "vip" }).catch((e) => e);
  expect(error).toBeInstanceOf(ConnectionError);
  expect(error.message).toContain("write-1:5432/app");
  expect(error.message).not.toContain("secret");
  expect(warnings).toEqual([`LakesORM: write database 1 of ${databaseConfigPath} could not be reached; the next queries go to write database 2`]);

  // the failed query is not sent again: the next ones go to write-2
  await DB.table<User>("users").create({ email: "a@b.c", role: "vip" });
  await DB.transaction(async () => {});
  expect(where()).toEqual(["write-2", "write-2 client", "write-2 client"]);
});

test("a wrong password, a busy pool or a failing replica does not move the writes", async () => {
  LakesPool.useDatabaseConfig({ writes: [{ url: WRITE_1 }, { url: WRITE_2 }], replicas: [{ url: REPLICA_1 }] });

  register(WRITE_1, "write-1", { code: "28P01" });
  await expect(DB.table<User>("users").create({ email: "a@b.c", role: "vip" })).rejects.toThrow("28P01");

  // the write attempt made the reads sticky: forget it, to reach the replica
  LakesPool.forgetWrites();
  register(REPLICA_1, "replica-1", { code: "ECONNREFUSED" });
  const error = await DB.table<User>("users").selectQuery().execute().catch((e) => e);
  expect(error).toBeInstanceOf(ConnectionError);
  expect(error.message).toContain("replica-1");

  expect(warnings).toEqual([]);
  expect(LakesPool.writeUrl()).toBe(WRITE_1);
});

test("a write database that turned read-only (25006) gives its place to the next one", async () => {
  LakesPool.useDatabaseConfig({ writes: [{ url: WRITE_1 }, { url: WRITE_2 }] });
  LakesPool.set(WRITE_1, {
    ending: false,
    query: async () => { throw Object.assign(new Error("cannot execute INSERT in a read-only transaction"), { code: "25006", severity: "ERROR" }); },
    connect: async () => { throw new Error("unused"); },
    end: async () => {},
  });
  Object.defineProperty(LakesPool.get(WRITE_1)!, "connectionString", { value: WRITE_1 });

  await expect(DB.table<User>("users").create({ email: "a@b.c", role: "vip" })).rejects.toThrow();
  expect(LakesPool.writeUrl()).toBe(WRITE_2);
});

test("withOnly() loads the parents and their relations from the replicas, or from the write database with usePrimary()", async () => {
  const orders = DB.table<{ id?: number; userId: number }>("orders");
  const users = DB.table<User>("users");
  const query = () => users.selectWithQuery().withOnly({ type: "many", foreignKey: "userId", targetModel: orders, tableKey: "id" } as any);

  await query().execute();
  expect(where()).toEqual(["replica-1", "replica-2"]);

  log = [];
  await query().usePrimary().execute();
  expect(where()).toEqual(["write-1", "write-1"]);
});

// ---- database-config.ts ----

let dir: string;
beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), "lakes-config-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const library = path.resolve(import.meta.dir, "../src/database/lakes/pools/lakes-pool.ts");

test("LakesPool loads database-config.ts and uses it", async () => {
  const file = path.join(dir, "database-config.ts");
  await writeFile(file, `import { defineDatabaseConfig } from ${JSON.stringify(library)};
export default defineDatabaseConfig({ writes: [{ url: ${JSON.stringify(WRITE_2)} }], replicas: [] });
`);

  LakesPool.resetDatabaseConfig();
  expect(LakesPool.loadDatabaseConfig(file)).toEqual({ writes: [{ url: WRITE_2 }], replicas: [] });

  await DB.table<User>("users").create({ email: "a@b.c", role: "vip" });
  expect(where()).toEqual(["write-2"]);
});

test("without database-config.ts there is no configuration, and every query runs on DATABASE_URL", async () => {
  LakesPool.resetDatabaseConfig();
  expect(LakesPool.loadDatabaseConfig(path.join(dir, "missing.ts"))).toBeNull();

  // in this repository there is no src/database/lakes/database-config.ts either: the first query looks for it
  LakesPool.resetDatabaseConfig();
  await DB.table<User>("users").create({ email: "a@b.c", role: "vip" });
  expect(LakesPool.databaseConfig()).toBeNull();
  await DB.table<User>("users").selectQuery().execute();
  expect(where()).toEqual(["env-primary", "env-primary"]);
});

test("a database-config.ts without a default export, or that fails to load, is a ConfigurationError that names it", async () => {
  const empty = path.join(dir, "empty.ts");
  await writeFile(empty, "export const replicas = [];\n");
  LakesPool.resetDatabaseConfig();
  expect(() => LakesPool.loadDatabaseConfig(empty)).toThrow("must export its configuration as default");

  const listless = path.join(dir, "listless.ts");
  await writeFile(listless, "export default { writes: 'postgres://x' };\n");
  LakesPool.resetDatabaseConfig();
  expect(() => LakesPool.loadDatabaseConfig(listless)).toThrow(`LakesORM: writes in ${listless} must be a list of databases`);

  const broken = path.join(dir, "broken.ts");
  await writeFile(broken, "import { nothing } from './not-there';\nexport default nothing;\n");
  LakesPool.resetDatabaseConfig();
  expect(() => LakesPool.loadDatabaseConfig(broken)).toThrow(`LakesORM: ${broken} could not be loaded`);
});

// ---- lakes database --config ----

test("database-config.ts is written next to ctl.ts, with writes and replicas given by host, port, username, password by default", async () => {
  expect(databaseConfigPath).toBe("./src/database/lakes/database-config.ts");

  const template = new DatabaseConfigTemplate();
  const file = path.join(dir, "src/database/lakes/database-config.ts");

  expect(await template.writeConfig({}, file)).toEqual({ path: file, replaced: false });
  const content = await readFile(file, "utf8");
  expect(content).toContain(`import { defineDatabaseConfig } from "lakesorm";`);
  expect(content).toContain("writes: [");
  expect(content).toContain("replicas: [");
  for (const variable of template.variables("host")) expect(content).toContain(`process.env.${variable},`);
  expect(content).not.toContain("url: process.env");
  expect(content).toContain("sticky: true,");
  expect(content).toContain("stickySeconds: 10,");

  await writeFile(file, "// the project's own settings\n");
  await expect(template.writeConfig({}, file)).rejects.toThrow("already exists. Edit it to change the databases, or run the command again with --force");
  expect(await readFile(file, "utf8")).toBe("// the project's own settings\n");

  expect(await template.writeConfig({ force: true, style: "url" }, file)).toEqual({ path: file, replaced: true });
  const urls = await readFile(file, "utf8");
  expect(urls).toContain("{ url: process.env.DATABASE_URL },");
  expect(urls).toContain("{ url: process.env.DATABASE_READ_URL },");
  expect(urls).not.toContain("host: process.env");
});

// ---- APP_KEY, DB_DRIVER, CONNECTION_LIMIT, CONNECTION_WAIT_TIME, SSL_MODE ----

test("sslMode of database-config.ts comes before SSL_MODE of .env; left out or empty, .env", async () => {
  await withEnv({ SSL_MODE: "false" }, () => {
    LakesPool.useDatabaseConfig({ sslMode: true });
    expect(LakesPool.sslMode()).toBe(true);
    expect(LakesPool.settingsFor("postgres://x").ssl).toBe(true);

    LakesPool.useDatabaseConfig({ sslMode: "" });
    expect(LakesPool.sslMode()).toBe(false);

    LakesPool.useDatabaseConfig({ sslMode: false });
    expect(LakesPool.sslMode()).toBe(false);

    // sslPath of database-config.ts comes before SSL_PATH, from the project's folder
    process.env.SSL_PATH = "env-ca.pem";
    LakesPool.useDatabaseConfig({ sslMode: true, sslPath: "certs/config-ca.pem" });
    expect(LakesPool.sslPath()).toBe(path.resolve(process.cwd(), "certs/config-ca.pem"));
    LakesPool.useDatabaseConfig({ sslMode: true, sslPath: "" });
    expect(LakesPool.sslPath()).toBe(path.resolve(process.cwd(), "env-ca.pem"));
    delete process.env.SSL_PATH;
    LakesPool.useDatabaseConfig(null);
  });
});

// runs `work` with the variables of `env` (undefined: not set), then puts them back
async function withEnv<R>(env: Record<string, string | undefined>, work: () => R | Promise<R>): Promise<R> {
  const saved = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(env)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  try {
    return await work();
  } finally {
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
}

test("driver, appKey, connectionLimit and connectionWaitTime come from database-config.ts, else from .env", async () => {
  const configKey = randomBytes(32).toString("base64");
  const envKey = randomBytes(32).toString("base64");

  await withEnv({ DB_DRIVER: "mysql", APP_KEY: envKey, CONNECTION_LIMIT: "3", CONNECTION_WAIT_TIME: "7" }, () => {
    LakesPool.useDatabaseConfig({ driver: "pgsql", appKey: configKey, connectionLimit: 25, connectionWaitTime: "2.5" });
    expect(LakesPool.driver()).toBe("pgsql");
    expect(LakesPool.appKey()).toBe(configKey);
    expect(LakesPool.size()).toBe(25);
    expect(LakesPool.waitTime("pgsql")).toBe(2.5);
    expect(LakesPool.settingsFor("postgres://x")).toMatchObject({ size: 25, waitTime: 2.5 });

    // a setting left out, or empty (its variable is not set), falls back to .env
    LakesPool.useDatabaseConfig({ driver: undefined, appKey: "", connectionLimit: " " });
    expect(LakesPool.driver()).toBe("mysql");
    expect(LakesPool.appKey()).toBe(envKey);
    expect(LakesPool.size()).toBe(3);
    expect(LakesPool.waitTime("pgsql")).toBe(7);

    // and the checks of .env apply to them
    LakesPool.useDatabaseConfig({ connectionLimit: "ten", connectionWaitTime: "soon" });
    expect(() => LakesPool.size()).toThrow("CONNECTION_LIMIT must be a whole number of connections, 1 or more (it is 'ten')");
    expect(() => LakesPool.waitTime("pgsql")).toThrow("CONNECTION_WAIT_TIME must be 'infinite' or a number of seconds above 0 (it is 'soon')");
  });
});

test("encrypted columns and ids use the appKey of database-config.ts", async () => {
  const configKey = randomBytes(32).toString("base64");
  await withEnv({ APP_KEY: undefined }, () => {
    LakesPool.useDatabaseConfig({ appKey: configKey });
    const encrypted = LakesCrypto.encryptColumn("secret");
    expect(LakesCrypto.forKey(configKey).decrypt(encrypted)).toBe("secret");
    expect(LakesCrypto.decryptId(LakesCrypto.encryptId(42))).toBe("42");

    LakesPool.useDatabaseConfig({});
    expect(() => LakesCrypto.encryptColumn("secret")).toThrow(ConfigurationError);
  });
});

test("DB_DRIVER of database-config.ts is enough: .env needs none", async () => {
  await withEnv({ DB_DRIVER: undefined }, async () => {
    LakesPool.useDatabaseConfig({ driver: "pgsql", writes: [{ url: WRITE_1 }] });
    const users = DB.table<User>("users");
    expect(users.selectQuery().driver).toBe("pgsql");
    await users.create({ email: "a@b.c", role: "vip" });
    expect(where()).toEqual(["write-1"]);

    // no driver anywhere: an error at the first query, not when the model is made
    LakesPool.useDatabaseConfig({ writes: [{ url: WRITE_1 }] });
    const later = DB.table<User>("users").selectQuery();
    await expect(later.execute()).rejects.toThrow("LakesORM: DB_DRIVER is not set. Add it to the project's .env: DB_DRIVER=pgsql (PostgreSQL) or DB_DRIVER=sqlite (or set driver in src/database/lakes/database-config.ts)");
  });
});

test("LakesPool loads src/database/lakes/database-config.ts of the working directory by itself, before any query, once", async () => {
  const project = await mkdtemp(path.join(tmpdir(), "lakes-project-"));
  const file = path.join(project, "src/database/lakes/database-config.ts");
  const configKey = randomBytes(32).toString("base64");
  await new DatabaseConfigTemplate().writeConfig({ style: "url" }, file);
  await writeFile(file, (await readFile(file, "utf8")).replace('"lakesorm"', JSON.stringify(library)));

  const cwd = process.cwd();
  try {
    await withEnv({ DB_DRIVER: "pgsql", APP_KEY: configKey, CONNECTION_LIMIT: "4", DATABASE_URL: WRITE_2, DATABASE_READ_URL: REPLICA_1 }, async () => {
      process.chdir(project);
      LakesPool.resetDatabaseConfig();

      // the first setting needed loads it: the key of an encryption made before any query
      expect(LakesCrypto.forKey(configKey).decrypt(LakesCrypto.encryptColumn("x"))).toBe("x");
      expect(LakesPool.databaseConfig()).toMatchObject({ driver: "pgsql", connectionLimit: "4", writes: [{ url: WRITE_2 }], replicas: [{ url: REPLICA_1 }] });
      expect(LakesPool.size()).toBe(4);
    });
  } finally {
    process.chdir(cwd);
    await rm(project, { recursive: true, force: true });
  }
});

test("database --config --url: the write database and the read replica are both given by URL", async () => {
  const file = path.join(dir, "database-config.ts");
  await writeFile(file, new DatabaseConfigTemplate().content("url").replace('"lakesorm"', JSON.stringify(library)));

  await withEnv({ DATABASE_URL: WRITE_2, DATABASE_READ_URL: REPLICA_1 }, async () => {
    LakesPool.resetDatabaseConfig();
    LakesPool.loadDatabaseConfig(file);
    const users = DB.table<User>("users");

    await users.selectQuery().execute();
    await users.create({ email: "a@b.c", role: "vip" });
    LakesPool.forgetWrites();
    await users.where("role", "vip").first();

    expect(where()).toEqual(["replica-1", "write-2", "replica-1"]);
  });

  // with DATABASE_READ_URL empty, every query goes to DATABASE_URL
  await withEnv({ DATABASE_URL: WRITE_2, DATABASE_READ_URL: "" }, async () => {
    log = [];
    LakesPool.resetDatabaseConfig();
    // a new file: a module is loaded once per process
    const again = path.join(dir, "database-config-again.ts");
    await writeFile(again, await readFile(file, "utf8"));
    LakesPool.loadDatabaseConfig(again);
    await DB.table<User>("users").selectQuery().execute();
    expect(where()).toEqual(["write-2"]);
  });
});

test("the generated database-config.ts loads as written, in both styles, and type-checks against the library", async () => {
  const template = new DatabaseConfigTemplate();
  const env = {
    DB_HOST: "db", DB_PORT: "", DB_USERNAME: "app", DB_PASSWORD: "pw", DB_DATABASE: "shop",
    DB_READ_HOST: "replica", DB_READ_PORT: "6432", DB_READ_USERNAME: "reader", DB_READ_PASSWORD: "", DB_READ_DATABASE: "shop",
    DATABASE_READ_URL: REPLICA_2,
  };
  const saved = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);

  try {
    for (const style of ["host", "url"] as const) {
      const file = path.join(dir, `database-config-${style}.ts`);
      await writeFile(file, template.content(style).replace('"lakesorm"', JSON.stringify(library)));
      LakesPool.resetDatabaseConfig();
      LakesPool.loadDatabaseConfig(file);

      if (style === "host") {
        expect(LakesPool.writeUrl()).toBe("postgres://app:pw@db:5432/shop");
        expect(LakesPool.replicaUrls()).toEqual(["postgres://reader@replica:6432/shop"]);
      } else {
        expect(LakesPool.writeUrl()).toBe(ENV_PRIMARY);
        expect(LakesPool.replicaUrls()).toEqual([REPLICA_2]);
      }
    }
  } finally {
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

test("LakesCtlService.createDatabaseConfig() writes the file with -c only, by host or with --url by URL, then updates .env", async () => {
  const calls: unknown[] = [];
  const envCalls: string[][] = [];
  const infos: string[] = [];
  setLakesLogger({ info: (message: string) => { infos.push(message); }, warn: () => {}, error: () => {} });
  const template = Object.assign(new DatabaseConfigTemplate(), {
    writeConfig: async (options: unknown) => { calls.push(options); return { path: "x", replaced: false }; },
  });
  // a .env that already sets DB_PASSWORD; nothing is written to the repository's .env
  const env = Object.assign(new EnvTemplate(), {
    addMissing: async (variables: [string, string][]) => {
      envCalls.push(variables.map(([name]) => name));
      const added = variables.map(([name]) => name).filter((name) => name !== "DB_PASSWORD");
      return { path: ".env", created: false, added, kept: variables.length > 2 ? ["DB_PASSWORD"] : [] };
    },
  });
  const ctl = new LakesCtlService({} as any, {} as any, undefined, template, env);

  await ctl.createDatabaseConfig({});
  await ctl.createDatabaseConfig({ config: true });
  await ctl.createDatabaseConfig({ config: true, url: true, force: true });

  expect(calls).toEqual([{ force: undefined, style: "host", replicas: true }, { force: true, style: "url", replicas: true }]);
  expect(envCalls).toEqual([template.variables("host"), template.variables("url")]);
  expect(infos).toContain(
    ".env updated: added DB_DRIVER, APP_KEY, CONNECTION_LIMIT, CONNECTION_WAIT_TIME, SSL_MODE, SSL_PATH, DB_HOST, DB_PORT, DB_USERNAME, DB_DATABASE, "
    + "DB_READ_HOST, DB_READ_PORT, DB_READ_USERNAME, DB_READ_PASSWORD, DB_READ_DATABASE (DB_HOST, DB_USERNAME, DB_DATABASE filled from DATABASE_URL)"
  );
  expect(infos).toContain(".env: kept DB_PASSWORD, already set");
  // a value is never printed
  expect(infos.join(" ")).not.toContain("env-primary");
});

test("lakes database --config warns when the write database it leaves in .env is empty", async () => {
  const warns: string[] = [];
  setLakesLogger({ info: () => {}, warn: (message: string) => { warns.push(message); }, error: () => {} });
  const template = Object.assign(new DatabaseConfigTemplate(), {
    writeConfig: async () => ({ path: "./src/database/lakes/database-config.ts", replaced: false }),
  });
  // a .env without the variables: all of them are added
  const env = Object.assign(new EnvTemplate(), {
    addMissing: async (variables: [string, string][]) => ({ path: ".env", created: false, added: variables.map(([name]) => name), kept: [] }),
  });
  const ctl = new LakesCtlService({} as any, {} as any, undefined, template, env);

  await withEnv({ DATABASE_URL: undefined }, async () => {
    await ctl.createDatabaseConfig({ config: true });
    await ctl.createDatabaseConfig({ config: true, url: true });
  });
  expect(warns).toEqual([
    "LakesORM: the write database of ./src/database/lakes/database-config.ts is empty: set DB_HOST, DB_USERNAME, DB_DATABASE in .env. Until then, every query fails with a ConfigurationError",
    "LakesORM: the write database of ./src/database/lakes/database-config.ts is empty: set DATABASE_URL in .env. Until then, every query fails with a ConfigurationError",
  ]);

  // filled from DATABASE_URL: nothing to say
  warns.length = 0;
  await withEnv({ DATABASE_URL: WRITE_1 }, async () => {
    await ctl.createDatabaseConfig({ config: true });
    await ctl.createDatabaseConfig({ config: true, url: true });
  });
  expect(warns).toEqual([]);
});

// ---- .env ----

// what Bun reads from the .env of `dir` (a bun process started there)
async function bunReads(dir: string, names: string[]): Promise<Record<string, string | undefined>> {
  const script = `console.log(JSON.stringify(Object.fromEntries(${JSON.stringify(names)}.map((n) => [n, process.env[n]]))))`;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !names.includes(key)));
  const child = Bun.spawn([process.execPath, "-e", script], { cwd: dir, env, stdout: "pipe" });
  return JSON.parse(await new Response(child.stdout).text());
}

test("lakes database --config adds the variables .env does not set, filled from DATABASE_URL, and keeps the others", async () => {
  const envFile = path.join(dir, ".env");
  await writeFile(envFile, "DATABASE_URL=postgres://x\nDB_DRIVER=pgsql\nexport DB_PASSWORD=mine\nPEM=\"-----BEGIN\nDB_HOST=inside-a-value\n-----END\"\n");

  const template = new DatabaseConfigTemplate();
  const values = template.envValues("host", "postgres://app%20user:p%40ss$HOME%23w@db.example:6543/shop");
  expect(values).toEqual([
    ["DB_DRIVER", "pgsql"], ["APP_KEY", ""], ["CONNECTION_LIMIT", "15"], ["CONNECTION_WAIT_TIME", "infinite"], ["SSL_MODE", "false"], ["SSL_PATH", ""],
    ["DB_HOST", "db.example"], ["DB_PORT", "6543"], ["DB_USERNAME", "app user"], ["DB_PASSWORD", "p@ss$HOME#w"], ["DB_DATABASE", "shop"],
    ["DB_READ_HOST", ""], ["DB_READ_PORT", "5432"], ["DB_READ_USERNAME", ""], ["DB_READ_PASSWORD", ""], ["DB_READ_DATABASE", ""],
  ]);

  const written = await new EnvTemplate().addMissing(values, envFile);
  expect(written.created).toBe(false);
  expect(written.kept).toEqual(["DB_DRIVER", "DB_PASSWORD"]);
  expect(written.added).toEqual(template.variables("host").filter((name) => name !== "DB_PASSWORD" && name !== "DB_DRIVER"));

  const content = await readFile(envFile, "utf8");
  expect(content).toStartWith("DATABASE_URL=postgres://x\nDB_DRIVER=pgsql\nexport DB_PASSWORD=mine\n");
  expect(content).toContain("\n\nAPP_KEY=\nCONNECTION_LIMIT=15\nCONNECTION_WAIT_TIME=infinite\nSSL_MODE=false\nSSL_PATH=\nDB_HOST=db.example\nDB_PORT=6543\nDB_USERNAME=`app user`\n");

  // Bun reads every value back as it was given
  expect(await bunReads(dir, ["DB_HOST", "DB_PORT", "DB_USERNAME", "DB_PASSWORD", "DB_DATABASE", "DB_READ_HOST", "DB_READ_PORT"])).toEqual({
    DB_HOST: "db.example", DB_PORT: "6543", DB_USERNAME: "app user", DB_PASSWORD: "mine", DB_DATABASE: "shop", DB_READ_HOST: "", DB_READ_PORT: "5432",
  });

  // run again: nothing to add, nothing written
  expect(await new EnvTemplate().addMissing(values, envFile)).toEqual({ path: envFile, created: false, added: [], kept: template.variables("host") });
  expect(await readFile(envFile, "utf8")).toBe(content);
});

test("values with $, #, quotes and spaces are written so that Bun reads them back unchanged; a new .env is private", async () => {
  const envFile = path.join(dir, ".env");
  const tricky: [string, string][] = [
    ["P1", "p@ss$HOME#w"], ["P2", "it's \"quoted\""], ["P3", "back`tick 'single'"], ["P4", "a\\b c"], ["P5", ""],
  ];
  expect((await new EnvTemplate().addMissing(tricky, envFile)).created).toBe(true);
  expect((await Bun.file(envFile).stat()).mode & 0o777).toBe(0o600);
  expect(await bunReads(dir, tricky.map(([name]) => name))).toEqual(Object.fromEntries(tricky));

  expect(() => EnvTemplate.quote("P6", "`'\"")).toThrow("Set P6 in .env by hand");
});

test("with --url, .env gets DATABASE_URL (when it is not set) and an empty DATABASE_READ_URL", () => {
  const template = new DatabaseConfigTemplate();
  expect(template.envValues("url", "postgres://x")).toEqual([
    ["DB_DRIVER", "pgsql"], ["APP_KEY", ""], ["CONNECTION_LIMIT", "15"], ["CONNECTION_WAIT_TIME", "infinite"], ["SSL_MODE", "false"], ["SSL_PATH", ""],
    ["DATABASE_URL", "postgres://x"], ["DATABASE_READ_URL", ""],
  ]);
  expect(template.envValues("host", "")[6]).toEqual(["DB_HOST", ""]);
  expect(template.envValues("host", "not a url")[9]).toEqual(["DB_PASSWORD", ""]);
});

test("lakes database -c / --config --url --force reach createDatabaseConfig; without -c it exits with code 1", async () => {
  const calls: unknown[] = [];
  const facade = { createDatabaseConfig: async (options: unknown) => { calls.push(options); } };

  const run = async (args: string[]) => {
    const argv = process.argv;
    const exit = spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const error = spyOn(console, "error").mockImplementation(() => {});
    const out = spyOn(process.stderr, "write").mockImplementation(() => true);
    process.argv = ["bun", "lakes", ...args];
    try {
      lakesOrmCtl(facade as any);
      for (let i = 0; i < 20; i++) await Bun.sleep(5);
      return exit.mock.calls[0]?.[0];
    } finally {
      process.argv = argv;
      exit.mockRestore();
      error.mockRestore();
      out.mockRestore();
    }
  };

  expect(await run(["database", "-c"])).toBeUndefined();
  expect(await run(["database", "--config", "--url", "--force"])).toBeUndefined();
  expect(await run(["database", "--config", "--remove-replicas"])).toBeUndefined();
  expect(calls).toEqual([
    { config: true, url: undefined, force: undefined, removeReplicas: undefined },
    { config: true, url: true, force: true, removeReplicas: undefined },
    { config: true, url: undefined, force: undefined, removeReplicas: true },
  ]);
  expect(await run(["database"])).toBe(1);
});

// ---- --remove-replicas ----

test("--remove-replicas empties the replicas of a database-config.ts that is there and keeps the rest of it", async () => {
  const file = path.join(dir, "database-config.ts");
  const template = new DatabaseConfigTemplate();
  const own = template.content("host").replace("stickySeconds: 10,", "stickySeconds: 3, // mine: replicas: [ 'not this' ]")
    .replace('"lakesorm"', JSON.stringify(library));
  await writeFile(file, own);

  const removed = await template.removeReplicas(file);
  expect(removed.found).toBe(true);
  expect(removed.removed).toBe(true);
  expect(removed.variables).toEqual(["DB_READ_HOST", "DB_READ_PORT", "DB_READ_USERNAME", "DB_READ_PASSWORD", "DB_READ_DATABASE", "DB_READ_HOST_2", "DB_READ_PORT_2"]);
  expect(removed.used).toContain("DB_HOST");

  const content = await readFile(file, "utf8");
  expect(content).toContain("  replicas: [],\n");
  expect(content).not.toContain("DB_READ_");
  expect(content).toContain("stickySeconds: 3, // mine: replicas: [ 'not this' ]");
  expect(content).toContain("host: process.env.DB_HOST,");

  // the file it leaves still loads, with no replica
  LakesPool.loadDatabaseConfig(file);
  expect(LakesPool.databaseConfig()?.replicas).toEqual([]);

  // run again: nothing to remove, nothing written
  expect(await template.removeReplicas(file)).toMatchObject({ found: true, removed: false, variables: [] });
  expect(await readFile(file, "utf8")).toBe(content);
});

test("--remove-replicas: no file is found: false; replicas that are not a list are left for the user", async () => {
  const template = new DatabaseConfigTemplate();
  expect(await template.removeReplicas(path.join(dir, "none.ts"))).toEqual({
    path: path.join(dir, "none.ts"), found: false, removed: false, variables: [], used: [],
  });

  const file = path.join(dir, "database-config.ts");
  await writeFile(file, "const mine = [];\nexport default defineDatabaseConfig({ replicas: mine });\n");
  expect(template.removeReplicas(file)).rejects.toThrow("set them to [] by hand");

  // a quoted key, with nested lists and a ] in a string
  await writeFile(file, "export default { 'replicas' : [ { url: process.env.MY_REPLICA, tags: [']'] } ], writes: [] };\n");
  expect(await template.removeReplicas(file)).toMatchObject({ removed: true, variables: ["MY_REPLICA"] });
  expect(await readFile(file, "utf8")).toBe("export default { 'replicas' : [], writes: [] };\n");
});

test("--remove-replicas without a file (or with --force) writes database-config.ts without replicas, and .env without replica variables", () => {
  const template = new DatabaseConfigTemplate();
  for (const style of ["host", "url"] as const) {
    const content = template.content(style, { replicas: false });
    expect(content).toContain("  replicas: [],\n");
    expect(content).toContain("--remove-replicas`");
    expect(DatabaseConfigTemplate.envNames(content.replace(/\/\/.*$/gm, "")).filter(DatabaseConfigTemplate.isReplicaVariable)).toEqual([]);
    expect(template.envValues(style, "postgres://x", { replicas: false }).map(([name]) => name))
      .toEqual(template.variables(style).filter((name) => !DatabaseConfigTemplate.isReplicaVariable(name)));
  }
});

test("EnvTemplate.remove() takes out the replica variables, multi-line values included, and keeps every other line", async () => {
  const envFile = path.join(dir, ".env");
  await writeFile(envFile, [
    "DATABASE_URL=postgres://x", "DB_HOST=db", "", "DB_READ_HOST=replica", "export DB_READ_PORT=5432",
    "DB_READ_PASSWORD=\"multi", "line\"", "DATABASE_READ_URL=", "DATABASE_READ_URL_2=postgres://r2", "", "APP_KEY=k", "",
  ].join("\n"));

  const removed = await new EnvTemplate().remove(DatabaseConfigTemplate.isReplicaVariable, envFile);
  expect(removed.removed).toEqual(["DB_READ_HOST", "DB_READ_PORT", "DB_READ_PASSWORD", "DATABASE_READ_URL", "DATABASE_READ_URL_2"]);
  expect(await readFile(envFile, "utf8")).toBe("DATABASE_URL=postgres://x\nDB_HOST=db\n\nAPP_KEY=k\n");

  // nothing left to remove; no .env: nothing to do
  expect(await new EnvTemplate().remove(DatabaseConfigTemplate.isReplicaVariable, envFile)).toEqual({ path: envFile, removed: [] });
  expect(await new EnvTemplate().remove(() => true, path.join(dir, "none"))).toEqual({ path: path.join(dir, "none"), removed: [] });
});

test("LakesCtlService --remove-replicas edits the file that is there, else writes one without replicas; then cleans .env", async () => {
  const infos: string[] = [];
  setLakesLogger({ info: (message: string) => { infos.push(message); }, warn: () => {}, error: () => {} });
  const writes: unknown[] = [];
  let found = true;
  const template = Object.assign(new DatabaseConfigTemplate(), {
    removeReplicas: async () => ({ path: "cfg", found, removed: found, variables: ["MY_REPLICA"], used: ["DB_HOST", "DB_READ_SHARED"] }),
    writeConfig: async (options: unknown) => { writes.push(options); return { path: "cfg", replaced: false }; },
  });
  const accepted: string[][] = [];
  const env = Object.assign(new EnvTemplate(), {
    addMissing: async (variables: [string, string][]) => ({ path: ".env", created: false, added: variables.map(([n]) => n), kept: [] }),
    remove: async (remove: (name: string) => boolean) => {
      const names = ["DB_HOST", "DB_READ_HOST", "DB_READ_SHARED", "DATABASE_READ_URL", "MY_REPLICA", "APP_KEY"];
      accepted.push(names.filter(remove));
      return { path: ".env", removed: names.filter(remove) };
    },
  });
  const ctl = new LakesCtlService({} as any, {} as any, undefined, template, env);

  await withEnv({ DATABASE_URL: WRITE_1 }, async () => {
    await ctl.createDatabaseConfig({ config: true, removeReplicas: true });
    found = false;
    await ctl.createDatabaseConfig({ config: true, removeReplicas: true });
    await ctl.createDatabaseConfig({ config: true, removeReplicas: true, force: true, url: true });
  });

  // edited in place: no write; then a new file without replicas, twice
  expect(writes).toEqual([{ force: undefined, style: "host", replicas: false }, { force: true, style: "url", replicas: false }]);
  expect(accepted[0]).toEqual(["DB_READ_HOST", "DATABASE_READ_URL", "MY_REPLICA"]);
  expect(accepted[1]).toEqual(["DB_READ_HOST", "DB_READ_SHARED", "DATABASE_READ_URL"]);
  expect(infos).toContain("cfg updated: replicas removed, every query goes to the write database");
  expect(infos.some((line) => line.startsWith(".env updated: added") && line.includes("DB_READ"))).toBe(false);
  expect(infos.some((line) => line.startsWith("Fill "))).toBe(false);
});

// ---- reads: replicas first, the write database only when they are busy, and never all of its connections ----

// makes the pool of `url` look full: all its connections busy (a fake pg pool reports them as pg does)
function busy(url: string, waiting = 0) {
  Object.assign((LakesPool.get(url) as any).pool, { totalCount: LakesPool.size(), idleCount: 0, waitingCount: waiting });
}

// a fake pool whose queries wait until release() is called; counts the queries running at once
function slowPool(name: string) {
  const state = { running: 0, most: 0, waiting: [] as (() => void)[] };
  const pool = {
    ending: false,
    query: async (sql: string) => {
      state.running++; state.most = Math.max(state.most, state.running);
      log.push(`${name}: ${norm(sql)}`);
      await new Promise<void>((resolve) => state.waiting.push(resolve));
      state.running--;
      return { rows: [], rowCount: 0 };
    },
    connect: async () => ({ query: async () => ({ rows: [] }), release: () => {} }),
    end: async () => {},
  };
  const release = () => { for (const go of state.waiting.splice(0)) go(); };
  return { pool, state, release };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

test("a replica is busy from 60% of its connections in use: 5 of 10 still takes reads, 6 of 10 sends them to the next one", async () => {
  LakesPool.useDatabaseConfig({ writes: [{ url: WRITE_1 }], replicas: [{ url: REPLICA_1 }, { url: REPLICA_2 }], sticky: false, connectionLimit: 10 });
  const users = DB.table<User>("users");
  const inUse = (url: string, count: number) => Object.assign((LakesPool.get(url) as any).pool, { totalCount: count, idleCount: 0, waitingCount: 0 });

  inUse(REPLICA_1, 5);
  expect(LakesPool.get(REPLICA_1)!.isBusyReplica()).toBe(false);
  await users.where("role", "vip").execute();
  inUse(REPLICA_1, 6);
  expect(LakesPool.get(REPLICA_1)!.isBusyReplica()).toBe(true);
  await users.where("role", "vip").execute();
  await users.where("role", "vip").execute();
  expect(where()).toEqual(["replica-1", "replica-2", "replica-2"]);

  // both replicas at 60%: the read overflows to the write database, which has free connections
  log = [];
  inUse(REPLICA_2, 6);
  await users.where("role", "vip").execute();
  expect(where()).toEqual(["write-1"]);
});

test("reads stay on the replicas while one is not busy, skipping a busy one; the write database takes none", async () => {
  LakesPool.useDatabaseConfig({ writes: [{ url: WRITE_1 }], replicas: [{ url: REPLICA_1 }, { url: REPLICA_2 }], sticky: false });
  busy(REPLICA_1);
  const users = DB.table<User>("users");

  for (let i = 0; i < 3; i++) await users.where("role", "vip").execute();
  expect(where()).toEqual(["replica-2", "replica-2", "replica-2"]);
});

test("when every replica is busy, reads go to the write database, even when its connections are taken: they wait for a read slot there", async () => {
  LakesPool.useDatabaseConfig({ writes: [{ url: WRITE_1 }], replicas: [{ url: REPLICA_1 }, { url: REPLICA_2 }], sticky: false });
  busy(REPLICA_1, 3);
  busy(REPLICA_2, 1);
  const users = DB.table<User>("users");

  await users.where("role", "vip").execute();
  busy(WRITE_1);
  await users.where("role", "vip").execute();
  expect(where()).toEqual(["write-1", "write-1"]);
});

test("busy counts the connections in use and the queries queued: 4 in use and 2 queued of 10 is 60%", () => {
  LakesPool.useDatabaseConfig({ writes: [{ url: WRITE_1 }], replicas: [{ url: REPLICA_1 }], connectionLimit: 10 });
  const replica = LakesPool.get(REPLICA_1)!;
  Object.assign((replica as any).pool, { totalCount: 6, idleCount: 2, waitingCount: 1 });   // 4 in use, 1 queued
  expect(replica.isBusyReplica()).toBe(false);
  Object.assign((replica as any).pool, { waitingCount: 2 });                                // 4 in use, 2 queued
  expect(replica.isBusyReplica()).toBe(true);
});

test("a write database of one connection lends none to reads: with the replicas busy, the read waits on the least busy replica", async () => {
  LakesPool.useDatabaseConfig({ writes: [{ url: WRITE_1 }], replicas: [{ url: REPLICA_1 }, { url: REPLICA_2 }], sticky: false, connectionLimit: 1 });
  busy(REPLICA_1, 3);
  busy(REPLICA_2, 1);

  await DB.table<User>("users").where("role", "vip").execute();
  expect(where()).toEqual(["replica-2"]);
});

test("reads take at most half of the write database's connections: the rest stay free for writes", async () => {
  // no replica: every read goes to the write database, in its read slots (CONNECTION_LIMIT 4: 2 slots)
  LakesPool.useDatabaseConfig({ writes: [{ url: WRITE_1 }], replicas: [], connectionLimit: 4 });
  const slow = slowPool("write-1");
  LakesPool.set(WRITE_1, slow.pool as any);
  const users = DB.table<User>("users");

  const reads = Array.from({ length: 5 }, () => users.selectQuery().usePrimary().execute());
  await settle();
  expect(slow.state.running).toBe(2);

  // a write is not held back by the waiting reads
  const write = users.create({ email: "a@b.c", role: "vip" });
  await settle();
  expect(slow.state.running).toBe(3);

  for (let i = 0; i < 6 && slow.state.waiting.length; i++) { slow.release(); await settle(); }
  await Promise.all([...reads, write]);
  expect(slow.state.most).toBe(3);   // 2 reads + 1 write, never more reads than the slots
  expect(where().length).toBe(6);
});

test("with replicas, the write database lends half its connections to reads, and none when it has one connection", () => {
  expect(LakesPool.readSlots(10, true)).toBe(5);
  expect(LakesPool.readSlots(3, true)).toBe(1);
  expect(LakesPool.readSlots(1, true)).toBe(0);
  // with no replica, reads need somewhere to run
  expect(LakesPool.readSlots(1, false)).toBe(1);
});

test("a read that waits longer than CONNECTION_WAIT_TIME for a read slot of the write database is a ConnectionError", async () => {
  LakesPool.useDatabaseConfig({ writes: [{ url: WRITE_1 }], replicas: [], connectionLimit: 2, connectionWaitTime: 0.02 });
  const slow = slowPool("write-1");
  LakesPool.set(WRITE_1, slow.pool as any);
  const users = DB.table<User>("users");

  const first = users.selectQuery().usePrimary().execute();
  await expect(users.selectQuery().usePrimary().execute()).rejects.toThrow("lends to reads (the other 1 are kept for writes)");
  slow.release();
  await first;
});

test("the standby write databases take no reads; after a failover, the new write database is the one reads overflow to", async () => {
  LakesPool.useDatabaseConfig({ writes: [{ url: WRITE_1 }, { url: WRITE_2 }], replicas: [{ url: REPLICA_1 }], sticky: false });
  const users = DB.table<User>("users");

  await users.where("role", "vip").execute();
  busy(REPLICA_1);
  await users.where("role", "vip").execute();
  LakesPool.writeFailed(WRITE_1);
  await users.where("role", "vip").execute();
  expect(where()).toEqual(["replica-1", "write-1", "write-2"]);
});
