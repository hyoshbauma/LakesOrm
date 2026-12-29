import { afterEach, expect, test } from "bun:test";
import { LakesPool } from "../src/database/lakes/pools/lakes-pool";
import { PostgresPool } from "../src/database/lakes/pools/postgres-pool";
import { SqlitePool } from "../src/database/lakes/pools/sqlite-pool";
import { MySqlPool } from "../src/database/lakes/pools/mysql-pool";
import { ConfigurationError } from "../src/database/lakes/tools/lakes-error";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { X509Certificate } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.DB_DRIVER = "pgsql";

const savedLimit = process.env.CONNECTION_LIMIT;
const savedWait = process.env.CONNECTION_WAIT_TIME;
const savedSsl = process.env.SSL_MODE;
const savedSslPath = process.env.SSL_PATH;
afterEach(() => {
  if (savedSslPath === undefined) delete process.env.SSL_PATH; else process.env.SSL_PATH = savedSslPath;
  if (savedSsl === undefined) delete process.env.SSL_MODE; else process.env.SSL_MODE = savedSsl;
  if (savedLimit === undefined) delete process.env.CONNECTION_LIMIT; else process.env.CONNECTION_LIMIT = savedLimit;
  if (savedWait === undefined) delete process.env.CONNECTION_WAIT_TIME; else process.env.CONNECTION_WAIT_TIME = savedWait;
});

// the pg Pool inside a LakesPool, to check what it was given
const pgOptions = (pool: LakesPool) => (pool as any).pool.options;

test("pool size: CONNECTION_LIMIT from .env, 15 when it is not set", () => {
  delete process.env.CONNECTION_LIMIT;
  expect(LakesPool.size()).toBe(15);
  expect(LakesPool.DEFAULT_SIZE).toBe(15);

  process.env.CONNECTION_LIMIT = "25";
  expect(LakesPool.size()).toBe(25);

  process.env.CONNECTION_LIMIT = " ";
  expect(LakesPool.size()).toBe(15);
});

test("a CONNECTION_LIMIT that is not a whole number of 1 or more is a ConfigurationError", () => {
  for (const wrong of ["0", "-1", "ten", "2.5"]) {
    process.env.CONNECTION_LIMIT = wrong;
    expect(() => LakesPool.size()).toThrow(`LakesORM: CONNECTION_LIMIT must be a whole number of connections, 1 or more (it is '${wrong}')`);
  }
});

test("SSL_MODE: true or false (any case), undefined when it is not set; anything else is a ConfigurationError", () => {
  delete process.env.SSL_MODE;
  expect(LakesPool.sslMode()).toBeUndefined();
  process.env.SSL_MODE = " ";
  expect(LakesPool.sslMode()).toBeUndefined();
  process.env.SSL_MODE = "true";
  expect(LakesPool.sslMode()).toBe(true);
  process.env.SSL_MODE = " TRUE ";
  expect(LakesPool.sslMode()).toBe(true);
  process.env.SSL_MODE = "False";
  expect(LakesPool.sslMode()).toBe(false);

  for (const wrong of ["yes", "1", "require"]) {
    process.env.SSL_MODE = wrong;
    expect(() => LakesPool.sslMode()).toThrow(ConfigurationError);
    expect(() => LakesPool.sslMode()).toThrow(`LakesORM: SSL_MODE must be true or false (it is '${wrong}')`);
  }
});

test("open(): SSL_MODE reaches pg as ssl; not set, pg gets no ssl option (its default)", () => {
  delete process.env.SSL_MODE;
  expect("ssl" in pgOptions(LakesPool.open("postgres://u:p@localhost:5432/db"))).toBe(false);

  process.env.SSL_MODE = "true";
  const secure = LakesPool.open("postgres://u:p@localhost:5432/db");
  expect(secure.settings.ssl).toBe(true);
  expect(pgOptions(secure).ssl).toBe(true);

  process.env.SSL_MODE = "false";
  expect(pgOptions(LakesPool.open("postgres://u:p@localhost:5432/db")).ssl).toBe(false);
});

const PEM = "-----BEGIN CERTIFICATE-----\nMIIBfake\n-----END CERTIFICATE-----\n";

test("SSL_PATH: the CA certificate reaches pg as ssl.ca, and turns SSL on when SSL_MODE is not set", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "lakes-ssl-"));
  try {
    const file = path.join(dir, "ca.pem");
    writeFileSync(file, PEM);

    delete process.env.SSL_MODE;
    process.env.SSL_PATH = file;
    expect(LakesPool.sslMode()).toBe(true);
    const pool = LakesPool.open("postgres://u:p@localhost:5432/db");
    expect(pool.settings).toMatchObject({ ssl: true, sslPath: file });
    expect(pgOptions(pool).ssl).toEqual({ ca: PEM });

    process.env.SSL_MODE = "true";
    expect(pgOptions(LakesPool.open("postgres://u:p@localhost:5432/db")).ssl).toEqual({ ca: PEM });

    // a relative path is from the project's folder
    process.env.SSL_PATH = "certs/ca.pem";
    expect(LakesPool.sslPath()).toBe(path.join(process.cwd(), "certs/ca.pem"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// a real self-signed certificate (CN=lakes-test), in PEM; its DER form is the base64 between the lines
const REAL_PEM = Bun.spawnSync(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "/dev/null",
  "-days", "1", "-subj", "/CN=lakes-test"]).stdout.toString();

test("SSL_PATH: a .crt in PEM or in DER (binary) is read too; DER is turned into PEM", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "lakes-ssl-"));
  try {
    expect(REAL_PEM).toContain("-----BEGIN CERTIFICATE-----");
    const der = Buffer.from(REAL_PEM.replace(/-----[A-Z ]+-----|\s/g, ""), "base64");

    const pemCrt = path.join(dir, "ca.crt");
    writeFileSync(pemCrt, REAL_PEM);
    expect(PostgresPool.certificate(pemCrt)).toBe(REAL_PEM);

    const derCrt = path.join(dir, "ca-der.CRT");
    writeFileSync(derCrt, der);
    const converted = PostgresPool.certificate(derCrt);
    expect(converted).toStartWith("-----BEGIN CERTIFICATE-----\n");
    expect(converted.split("\n").every((line) => line.length <= 64)).toBe(true);
    expect(new X509Certificate(converted).subject).toBe("CN=lakes-test");

    delete process.env.SSL_MODE;
    process.env.SSL_PATH = derCrt;
    expect(pgOptions(LakesPool.open("postgres://u:p@localhost:5432/db")).ssl).toEqual({ ca: converted });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SSL_PATH: a missing file, a file that is not PEM, or SSL_MODE=false is a ConfigurationError", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "lakes-ssl-"));
  try {
    delete process.env.SSL_MODE;
    process.env.SSL_PATH = path.join(dir, "missing.pem");
    expect(() => LakesPool.open("postgres://u:p@localhost:5432/db")).toThrow(ConfigurationError);
    expect(() => LakesPool.open("postgres://u:p@localhost:5432/db")).toThrow(`SSL_PATH: no certificate file can be read at ${path.join(dir, "missing.pem")}`);

    const notPem = path.join(dir, "ca.crt");
    writeFileSync(notPem, "hello");
    process.env.SSL_PATH = notPem;
    expect(() => LakesPool.open("postgres://u:p@localhost:5432/db")).toThrow(`SSL_PATH: ${notPem} holds no certificate (PEM with -----BEGIN CERTIFICATE-----, or DER)`);

    // only .pem and .crt
    const other = path.join(dir, "ca.txt");
    writeFileSync(other, PEM);
    process.env.SSL_PATH = other;
    expect(() => LakesPool.open("postgres://u:p@localhost:5432/db")).toThrow(`SSL_PATH: ${other} must be a .pem or .crt certificate file`);

    process.env.SSL_MODE = "false";
    expect(() => LakesPool.sslMode()).toThrow("SSL_PATH is set but SSL_MODE is false");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("wait time: infinite for pgsql, 5 seconds for sqlite and 10 seconds for mysql by default", () => {
  delete process.env.CONNECTION_WAIT_TIME;
  expect(LakesPool.waitTime("pgsql")).toBe("infinite");
  expect(LakesPool.waitTime()).toBe("infinite");
  expect(LakesPool.waitTime("sqlite")).toBe(5);
  expect(LakesPool.waitTime("mysql")).toBe(10);
  expect([PostgresPool.defaultWaitTime, SqlitePool.defaultWaitTime, MySqlPool.defaultWaitTime]).toEqual(["infinite", 5, 10]);
});

test("CONNECTION_WAIT_TIME sets the pgsql wait time in seconds, or infinite; mysql keeps 10 seconds", () => {
  process.env.CONNECTION_WAIT_TIME = "30";
  expect(LakesPool.waitTime("pgsql")).toBe(30);
  expect(LakesPool.waitTime("mysql")).toBe(10);

  process.env.CONNECTION_WAIT_TIME = "2.5";
  expect(LakesPool.waitTime("pgsql")).toBe(2.5);

  for (const infinite of ["infinite", "INFINITE", " Infinite "]) {
    process.env.CONNECTION_WAIT_TIME = infinite;
    expect(LakesPool.waitTime("pgsql")).toBe("infinite");
  }

  process.env.CONNECTION_WAIT_TIME = "";
  expect(LakesPool.waitTime("pgsql")).toBe("infinite");
});

test("a CONNECTION_WAIT_TIME that is not 'infinite' or a number of seconds above 0 is a ConfigurationError", () => {
  for (const wrong of ["0", "-5", "soon", "forever", "0.0001"]) {
    process.env.CONNECTION_WAIT_TIME = wrong;
    expect(() => LakesPool.waitTime("pgsql")).toThrow(
      `LakesORM: CONNECTION_WAIT_TIME must be 'infinite' or a number of seconds above 0 (it is '${wrong}'); remove it from .env to wait without a limit`,
    );
  }
});

test("the wait time reaches pg in milliseconds as connectionTimeoutMillis; infinite is 0, pg's 'no limit'", async () => {
  delete process.env.CONNECTION_WAIT_TIME;
  const byDefault = LakesPool.open("postgres://u:p@localhost:5432/db");
  expect(byDefault.settings?.waitTime).toBe("infinite");
  expect(pgOptions(byDefault).connectionTimeoutMillis).toBe(0);

  process.env.CONNECTION_WAIT_TIME = "45";
  const fixed = LakesPool.open("postgres://u:p@localhost:5432/db");
  expect(pgOptions(fixed).connectionTimeoutMillis).toBe(45_000);

  process.env.CONNECTION_WAIT_TIME = "1.5";
  const fraction = LakesPool.open("postgres://u:p@localhost:5432/db");
  expect(pgOptions(fraction).connectionTimeoutMillis).toBe(1500);

  await Promise.all([byDefault.end(), fixed.end(), fraction.end()]);
});

test("open(): the pg pool gets the size, stays open, keeps connections alive and lets the process exit", async () => {
  process.env.CONNECTION_LIMIT = "15";
  process.env.CONNECTION_WAIT_TIME = "30";
  const pool = LakesPool.open("postgres://u:p@localhost:5432/db");

  expect(pool.settings).toEqual({
    connectionString: "postgres://u:p@localhost:5432/db",
    driver: "pgsql",
    size: 15,
    waitTime: 30,
    stayOpen: true,
    keepAlive: true,
    exitWhenIdle: true,
  });
  expect(pgOptions(pool)).toMatchObject({
    connectionString: "postgres://u:p@localhost:5432/db",
    max: 15,
    connectionTimeoutMillis: 30_000,
    idleTimeoutMillis: 0,
    keepAlive: true,
    allowExitOnIdle: true,
  });

  expect(pool.ending).toBe(false);
  await pool.end();
  expect(pool.ending).toBe(true);
});

test("queries reuse the pool: query() goes to pg's pool.query(), which lends an open connection", async () => {
  const sent: unknown[] = [];
  const pool = new LakesPool({
    query: async (sql: string, params: unknown[]) => { sent.push([sql, params]); return { rows: [] }; },
    connect: async () => { throw new Error("not used"); },
    end: async () => {},
  } as any);

  await pool.query("SELECT $1", [1]);
  await pool.query("SELECT 2");
  expect(sent).toEqual([["SELECT $1", [1]], ["SELECT 2", []]]);
});

test("release(): a client goes back open, a broken one is closed", () => {
  const given: unknown[] = [];
  const client = { release: (destroy?: unknown) => { given.push(destroy); } } as any;

  LakesPool.release(client);
  LakesPool.release(client, true);

  // release() keeps the connection in the pool; release(true) makes pg close it
  expect(given).toEqual([undefined, true]);
});

test("stats(): size, open, idle and waiting connections", () => {
  const pool = new LakesPool(
    { query: async () => ({}), connect: async () => ({}), end: async () => {}, totalCount: 4, idleCount: 3, waitingCount: 1 } as any,
    { connectionString: "postgres://x", driver: "pgsql", size: 8, waitTime: "infinite", stayOpen: true, keepAlive: true, exitWhenIdle: true },
  );
  expect(pool.stats()).toEqual({ size: 8, waitTime: "infinite", open: 4, idle: 3, waiting: 1 });
});

// runs `check` with DATABASE_URL and DB_DRIVER set as given (undefined: not set), then puts them back
async function withEnv(env: { DATABASE_URL?: string; DB_DRIVER?: string; DB_CONNECTION?: string }, check: () => unknown) {
  const keys = ["DATABASE_URL", "DB_DRIVER", "DB_CONNECTION"] as const;
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) {
    if (env[key] === undefined) delete process.env[key]; else process.env[key] = env[key];
  }
  try {
    await check();
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
  }
}

test("LakesPool.settings() and LakesPool.stats() before the first query: the settings to come, no pool opened", async () => {
  const url = "postgres://u:p@localhost:5432/not-opened";
  await withEnv({ DATABASE_URL: url, DB_DRIVER: "pgsql" }, () => {
    process.env.CONNECTION_LIMIT = "12";
    expect(LakesPool.settings()).toEqual({
      connectionString: url, driver: "pgsql", size: 12, waitTime: "infinite", stayOpen: true, keepAlive: true, exitWhenIdle: true,
    });
    expect(LakesPool.stats()).toEqual({ size: 12, waitTime: "infinite", open: 0, idle: 0, waiting: 0 });
    expect(LakesPool.get(url)).toBeUndefined();
  });
});

test("LakesPool.settings() and LakesPool.stats() are those of the open pool", async () => {
  const url = "postgres://u:p@localhost:5432/opened";
  await withEnv({ DATABASE_URL: url, DB_DRIVER: "pgsql" }, async () => {
    const pool = LakesPool.pool(url);
    try {
      expect(LakesPool.settings()).toBe(pool.settings!);
      expect(LakesPool.stats()).toEqual(pool.stats());

      LakesPool.set(url, { query: async () => ({}), connect: async () => ({}), end: async () => {}, totalCount: 3, idleCount: 1, waitingCount: 2 } as any);
      expect(LakesPool.stats()).toEqual({ ...LakesPool.pool(url).stats(), open: 3, idle: 1, waiting: 2 });
    } finally {
      await pool.end();
      LakesPool.delete(url);
    }
  });
});

test("LakesPool.settings() and LakesPool.stats() work with every driver: mysql gets its 10 s wait time", async () => {
  const url = "mysql://u:p@localhost:3306/shop";
  await withEnv({ DATABASE_URL: url, DB_DRIVER: "mysql" }, () => {
    process.env.CONNECTION_WAIT_TIME = "30";   // pgsql only: mysql keeps 10
    expect(LakesPool.settings()).toMatchObject({ connectionString: url, driver: "mysql", size: 10, waitTime: 10 });
    expect(LakesPool.stats()).toEqual({ size: 10, waitTime: 10, open: 0, idle: 0, waiting: 0 });
    expect(LakesPool.get(url)).toBeUndefined();
  });
});

test("LakesPool.settings() needs DATABASE_URL and DB_DRIVER (DB_CONNECTION is no longer read)", async () => {
  await withEnv({ DATABASE_URL: "postgres://u:p@localhost/db", DB_CONNECTION: "pgsql" }, () => {
    expect(LakesPool.driver()).toBe("");
    expect(() => LakesPool.settings()).toThrow("LakesORM: DB_DRIVER is not set");
  });
  await withEnv({ DATABASE_URL: "postgres://u:p@localhost/db" }, () => {
    expect(() => LakesPool.settings()).toThrow(ConfigurationError);
    expect(() => LakesPool.stats()).toThrow("LakesORM: DB_DRIVER is not set");
  });
  await withEnv({ DB_DRIVER: "pgsql" }, () => {
    expect(() => LakesPool.settings()).toThrow("LakesORM: DATABASE_URL is not set");
    expect(() => LakesPool.stats()).toThrow(ConfigurationError);
  });
});

test("CONNECTION_WAIT_TIME above the longest timer (about 24.8 days) is a ConfigurationError, not a 1 ms timeout", () => {
  process.env.CONNECTION_WAIT_TIME = "99999999";
  expect(() => LakesPool.waitTime("pgsql")).toThrow("use 'infinite' to wait without a limit");

  process.env.CONNECTION_WAIT_TIME = String(LakesPool.MAX_WAIT_TIME);
  expect(LakesPool.waitTime("pgsql")).toBe(LakesPool.MAX_WAIT_TIME);
});

test("a DATABASE_URL that is not a valid URL is a ConfigurationError that doesn't print the password", () => {
  const error = (() => { try { LakesPool.open("postgres://admin:S3cr#t/pw@db.example/app"); } catch (e) { return e as Error; } })();
  expect(error?.message).toContain("DATABASE_URL is not a valid URL");
  expect(error?.message).not.toContain("S3cr");
});

test("new LakesPool() is a connection: its queries, clients and stats are those of the shared pool of DATABASE_URL", async () => {
  const url = "postgres://u:p@localhost:5432/shared";
  await withEnv({ DATABASE_URL: url, DB_DRIVER: "pgsql" }, async () => {
    const sent: string[] = [];
    const client = { query: async () => ({ rows: [] }), release() {} };
    LakesPool.set(url, { query: async (sql: string) => { sent.push(sql); return { rows: [{ one: 1 }] }; }, connect: async () => client, end: async () => {}, totalCount: 5, idleCount: 4, waitingCount: 0 } as any);
    try {
      const connection = new LakesPool();
      expect(connection.driver).toBe("pgsql");
      expect(connection.connectionString).toBe(url);
      expect(await connection.firstRow({ sql: "SELECT 1 AS one", params: [] })).toEqual({ one: 1 });
      expect(await connection.query("SELECT 2")).toEqual({ rows: [{ one: 1 }] } as any);
      expect(sent).toEqual(["SELECT 1 AS one", "SELECT 2"]);
      expect(connection.sharedPool()).toBe(LakesPool.get(url)!);
      expect(await connection.connectClient()).toBe(client as any);
      expect(connection.stats()).toEqual(LakesPool.get(url)!.stats());
    } finally {
      LakesPool.delete(url);
    }
  });
});

test("every driver's pool is run by LakesPool: PostgresPool, SqlitePool and MySqlPool (not supported yet)", () => {
  expect(LakesPool.DRIVERS).toEqual(["pgsql", "sqlite"]);
  expect(LakesPool.poolDriver("pgsql")).toBe(PostgresPool);
  expect(LakesPool.poolDriver("sqlite")).toBe(SqlitePool);
  expect(LakesPool.poolDriver("mysql", { supported: false })).toBe(MySqlPool);

  const pg = LakesPool.open("postgres://u:p@localhost:5432/db", "pgsql");
  expect((pg as any).pool).toBeInstanceOf(PostgresPool);
  const lite = LakesPool.open("sqlite::memory:", "sqlite");
  expect((lite as any).pool).toBeInstanceOf(SqlitePool);

  expect(() => LakesPool.poolDriver("mysql")).toThrow(
    "DB_DRIVER 'mysql' is not supported yet; LakesORM runs on PostgreSQL or SQLite: set DB_DRIVER=pgsql or DB_DRIVER=sqlite"
  );
  expect(() => LakesPool.open("mysql://u@h/db", "mysql")).toThrow(ConfigurationError);
  expect(() => MySqlPool.open(LakesPool.settingsFor("mysql://u@h/db", "mysql"))).toThrow("'mysql' is not supported yet");
  expect(() => LakesPool.poolDriver("oracle")).toThrow("DB_DRIVER 'oracle' is not supported; LakesORM runs on PostgreSQL or SQLite");
  expect(() => LakesPool.poolDriver("toString")).toThrow(ConfigurationError);
});
