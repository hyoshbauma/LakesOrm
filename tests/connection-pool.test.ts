import { expect, test } from "bun:test";
import { Database } from "../src/database/lakes/tools/database";
import { setLakesLogger, ConsoleLogger, forgetWarnings } from "../src/database/lakes/tools/lakes-logger";

class Probe extends Database {
  get pool() { return this.lakesOrm.db; }
  get transactionPool() { return this.sharedPool(); }
}

test("every builder uses the same pool", () => {
  process.env.DB_DRIVER = "pgsql";
  expect(new Probe().pool).toBe(new Probe().pool);
});

test("without DB_DRIVER in .env, the first query says to set it", () => {
  // the old name too, whatever the local .env holds
  const legacy = process.env.DB_CONNECTION;
  delete process.env.DB_DRIVER;
  delete process.env.DB_CONNECTION;
  try {
    const probe = new Probe();
    expect(probe.driver).toBe("");
    expect(() => probe.pool).toThrow("LakesORM: DB_DRIVER is not set. Add it to the project's .env: DB_DRIVER=pgsql");
  } finally {
    process.env.DB_DRIVER = "pgsql";
    if (legacy !== undefined) process.env.DB_CONNECTION = legacy;
  }
});

test("DB_CONNECTION, the old name of DB_DRIVER, still works and warns once to rename it", () => {
  forgetWarnings();
  const warnings: string[] = [];
  setLakesLogger({ info() {}, warn: (m) => { warnings.push(m); }, error() {} });
  delete process.env.DB_DRIVER;
  process.env.DB_CONNECTION = "pgsql";
  try {
    expect(new Probe().driver).toBe("pgsql");
    expect(new Probe().driver).toBe("pgsql");
    expect(warnings).toEqual(["LakesORM: DB_CONNECTION is now called DB_DRIVER: rename it in the project's .env (DB_DRIVER=pgsql)"]);
  } finally {
    delete process.env.DB_CONNECTION;
    process.env.DB_DRIVER = "pgsql";
    setLakesLogger(new ConsoleLogger());
  }
});

test("without DATABASE_URL in .env, the first query says to set it", () => {
  const url = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    expect(() => new Probe().pool).toThrow("LakesORM: DATABASE_URL is not set. Add it to the project's .env");
  } finally {
    if (url !== undefined) process.env.DATABASE_URL = url;
  }
});

test("a pool that was ended is replaced", async () => {
  process.env.DB_DRIVER = "pgsql";
  const first = new Probe().pool;
  await first.end();
  const second = new Probe().pool;
  expect(second).not.toBe(first);
  expect(second.ending).toBe(false);
});

test("a builder made before the pool was ended uses the replacement", async () => {
  process.env.DB_DRIVER = "pgsql";
  const probe = new Probe();
  const first = probe.pool;
  await first.end();

  expect(probe.pool).not.toBe(first);
  expect(probe.pool.ending).toBe(false);
  expect(probe.transactionPool).toBe(probe.pool);
});

test("each builder uses the DATABASE_URL it was created with, and shares its pool", () => {
  process.env.DB_DRIVER = "pgsql";
  const saved = process.env.DATABASE_URL;

  // a builder created before the application configured DATABASE_URL, e.g. at import: a clear error,
  // not a silent attempt on localhost:5432
  delete process.env.DATABASE_URL;
  expect(() => new Probe().pool).toThrow("LakesORM: DATABASE_URL is not set");

  process.env.DATABASE_URL = "postgres://app@db-a.example/a";
  const a = new Probe();
  process.env.DATABASE_URL = "postgres://app@db-b.example/b";
  const b = new Probe();

  expect(a.pool.settings?.connectionString).toBe("postgres://app@db-a.example/a");
  expect(b.pool.settings?.connectionString).toBe("postgres://app@db-b.example/b");
  expect(new Probe().pool).toBe(b.pool);

  if (saved === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = saved;
});
