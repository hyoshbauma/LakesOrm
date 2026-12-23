import { afterEach, expect, test } from "bun:test";
import { LakesPool } from "../src/database/lakes/tools/lakes-pool";
import { connections } from "../src/database/lakes/tools/connection";
import { DB } from "../src/database/lakes/models/table";

process.env.DB_DRIVER = "pgsql";

const savedLimit = process.env.CONNECTION_LIMIT;
const savedWait = process.env.CONNECTION_WAIT_TIME;
afterEach(() => {
  if (savedLimit === undefined) delete process.env.CONNECTION_LIMIT; else process.env.CONNECTION_LIMIT = savedLimit;
  if (savedWait === undefined) delete process.env.CONNECTION_WAIT_TIME; else process.env.CONNECTION_WAIT_TIME = savedWait;
});

// the pg Pool inside a LakesPool, to check what it was given
const pgOptions = (pool: LakesPool) => (pool as any).pool.options;

test("pool size: CONNECTION_LIMIT from .env, 10 when it is not set", () => {
  delete process.env.CONNECTION_LIMIT;
  expect(LakesPool.size()).toBe(10);
  expect(LakesPool.DEFAULT_SIZE).toBe(10);

  process.env.CONNECTION_LIMIT = "25";
  expect(LakesPool.size()).toBe(25);

  process.env.CONNECTION_LIMIT = " ";
  expect(LakesPool.size()).toBe(10);
});

test("a CONNECTION_LIMIT that is not a whole number of 1 or more is a ConfigurationError", () => {
  for (const wrong of ["0", "-1", "ten", "2.5"]) {
    process.env.CONNECTION_LIMIT = wrong;
    expect(() => LakesPool.size()).toThrow(`LakesORM: CONNECTION_LIMIT must be a whole number of connections, 1 or more (it is '${wrong}')`);
  }
});

test("wait time: infinite for pgsql and 10 seconds for mysql by default", () => {
  delete process.env.CONNECTION_WAIT_TIME;
  expect(LakesPool.waitTime("pgsql")).toBe("infinite");
  expect(LakesPool.waitTime()).toBe("infinite");
  expect(LakesPool.waitTime("mysql")).toBe(10);
  expect(LakesPool.DEFAULT_WAIT_TIME).toEqual({ pgsql: "infinite", mysql: 10 });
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
    { connectionString: "postgres://x", size: 8, waitTime: "infinite", stayOpen: true, keepAlive: true, exitWhenIdle: true },
  );
  expect(pool.stats()).toEqual({ size: 8, waitTime: "infinite", open: 4, idle: 3, waiting: 1 });
});

test("DB.pool() is the shared pool of DATABASE_URL", () => {
  const key = process.env.DATABASE_URL;
  const saved = connections.get(key);
  connections.set(key, { query: async () => ({}), connect: async () => ({}), end: async () => {}, totalCount: 2 } as any);
  try {
    expect(DB.pool()).toBe(connections.get(key)!);
    expect(DB.pool().stats().open).toBe(2);
  } finally {
    if (saved) connections.set(key, saved); else connections.delete(key);
  }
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
