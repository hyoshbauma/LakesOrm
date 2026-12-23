import { afterEach, expect, test } from "bun:test";
import { ConnectionRegistry, DatabaseConnection, connections } from "../src/database/lakes/builder/connection";
import { RowMapper } from "../src/database/lakes/builder/row-mapper";
import { Hydrator } from "../src/database/lakes/builder/hydrator";
import { ColumnEncryption, KeyRing } from "../src/database/lakes/tools/column-encryption";
import { NamingStrategy } from "../src/database/lakes/tools/naming";
import { Database } from "../src/database/lakes/builder/database";
import { TransactionBuilder } from "../src/database/lakes/builder/query-transaction";
import { DB } from "../src/database/lakes/models/table";
import { ConsoleLogger, lakesLogger, setLakesLogger, type LakesLogger } from "../src/database/lakes/logger";

process.env.DB_CONNECTION = "pgsql";
const KEY = Buffer.alloc(32, 7).toString("base64");
const savedKey = process.env.APP_KEY;

afterEach(() => {
  setLakesLogger(new ConsoleLogger());
  if (savedKey === undefined) delete process.env.APP_KEY; else process.env.APP_KEY = savedKey;
});

// a logger that keeps what it is given
function recording(): LakesLogger & { lines: string[] } {
  const lines: string[] = [];
  return { lines, info: (m) => lines.push(`info ${m}`), warn: (m) => lines.push(`warn ${m}`), error: (m) => lines.push(`error ${m}`) };
}

// a pool that only counts end()
function fakePool() {
  return { ending: false, ended: 0, async end() { this.ended++; this.ending = true; } };
}

test("NamingStrategy turns camelCase into snake_case and back", () => {
  const names = new NamingStrategy();
  expect(names.toSnake("firstName")).toBe("first_name");
  expect(names.toSnake("first_name")).toBe("first_name");
  expect(names.toCamel("order_item_id")).toBe("orderItemId");
});

test("RowMapper writes snake_case with encrypted columns, and reads them back", () => {
  process.env.APP_KEY = KEY;
  const mapper = new RowMapper({ values: ["phone"], ids: ["user_id"] }, new ColumnEncryption());

  const stored = mapper.toDatabase({ firstName: "Jane", phone: "0812", userId: 7 });
  expect(stored.first_name).toBe("Jane");
  expect(stored.phone).not.toBe("0812");
  expect(stored.user_id).not.toBe(7);

  expect(mapper.fromDatabase(stored)).toEqual({ firstName: "Jane", phone: "0812", userId: "7" });
  expect(mapper.fromDatabaseList([{ meta: { created_by: 1 } }])).toEqual([{ meta: { createdBy: 1 } }]);
});

test("the Hydrator is made of a NamingStrategy, a ColumnEncryption and a RowMapper", () => {
  process.env.APP_KEY = KEY;
  let encrypted = { values: [] as string[], ids: [] as string[] };
  const hydrator = new Hydrator(() => encrypted);

  expect(hydrator.naming).toBeInstanceOf(NamingStrategy);
  expect(hydrator.encryption).toBeInstanceOf(ColumnEncryption);
  expect(hydrator.rows).toBeInstanceOf(RowMapper);
  expect(hydrator.column("firstName")).toBe("first_name");

  // the encrypted columns are read on every use
  encrypted = { values: ["phone"], ids: [] };
  const stored = hydrator.dehydrate({ firstName: "Jane", phone: "0812" });
  expect(stored.first_name).toBe("Jane");
  expect(stored.phone).not.toBe("0812");
  expect(hydrator.hydrate(stored)).toEqual({ firstName: "Jane", phone: "0812" });
  expect(hydrator.hydrateAll([{ created_by: 1 }])).toEqual([{ createdBy: 1 }]);
});

test("KeyRing derives each key once", () => {
  const keys = new KeyRing();
  expect(keys.cipherFor(KEY)).toBe(keys.cipherFor(KEY));
  expect(keys.legacyCipher()).toBe(keys.legacyCipher());
  expect(keys.legacyCipher()).not.toBe(keys.cipherFor(KEY));
});

test("ConnectionRegistry keeps one pool per connection string and closeAll() ends them", async () => {
  const registry = new ConnectionRegistry();
  const a = fakePool(), b = fakePool();
  registry.set("postgres://a", a as any);
  registry.set("postgres://b", b as any);

  expect(registry.pool("postgres://a")).toBe(a as any);
  await registry.closeAll();

  expect([a.ended, b.ended]).toEqual([1, 1]);
  expect(registry.get("postgres://a")).toBeUndefined();
});

test("DB.disconnect() ends the shared pools", async () => {
  const key = process.env.DATABASE_URL;
  const saved = connections.get(key);
  const pool = fakePool();
  connections.set(key, pool as any);
  try {
    await DB.disconnect();
    expect(pool.ended).toBe(1);
  } finally {
    if (saved && !saved.ending) connections.set(key, saved);
  }
});

test("a DatabaseConnection sends queries on the pool of its registry", async () => {
  const registry = new ConnectionRegistry();
  const sent: string[] = [];
  registry.set(process.env.DATABASE_URL, { ending: false, query: async (sql: string) => { sent.push(sql); return { rows: [{ one: 1 }] }; } } as any);

  const connection = new DatabaseConnection(registry);
  expect(await connection.firstRow({ sql: "SELECT 1 AS one", params: [] })).toEqual({ one: 1 });
  expect(sent).toEqual(["SELECT 1 AS one"]);
});

test("the driver comes from .env and can be read, not replaced; no key is exposed", () => {
  const builder = new Database();
  expect(builder.driver).toBe("pgsql");
  expect((builder as any).appKey).toBeUndefined();
  expect(() => { (builder as any).driver = "mysql"; }).toThrow();
});

test("a query on the pool runs on a connection of its own, closed right after it", async () => {
  const registry = new ConnectionRegistry();
  const closed: unknown[] = [];
  registry.set(process.env.DATABASE_URL, {
    ending: false,
    connect: async () => ({ query: async () => ({ rows: [{ one: 1 }] }), release: (destroy?: unknown) => { closed.push(destroy); } }),
  } as any);

  const connection = new DatabaseConnection(registry);
  expect(await connection.firstRow({ sql: "SELECT 1 AS one", params: [] })).toEqual({ one: 1 });
  // release(true): pg-pool ends the connection instead of keeping it
  expect(closed).toEqual([true]);

  // also when the query fails
  registry.set(process.env.DATABASE_URL, {
    ending: false,
    connect: async () => ({ query: async () => { throw new Error("boom"); }, release: (destroy?: unknown) => { closed.push(destroy); } }),
  } as any);
  await expect(connection.firstRow({ sql: "SELECT 1", params: [] })).rejects.toThrow("boom");
  expect(closed).toEqual([true, true]);
});

test("the library's messages go to the logger set with setLakesLogger()", async () => {
  const logger = recording();
  setLakesLogger(logger);

  const key = process.env.DATABASE_URL;
  const saved = connections.get(key);
  connections.set(key, { connect: async () => ({ query: async () => ({ rows: [] }), release() {} }) } as any);

  const tx = new TransactionBuilder();
  try {
    await tx.begin();
  } finally {
    if (saved) connections.set(key, saved); else connections.delete(key);
  }
  tx.addOperation(async (c) => { await c.query("INSERT INTO users (email) VALUES ($1)", ["jane@doe.com"]); });
  await tx.build();

  expect(logger.lines).toEqual([
    "info BEGIN",
    'info INSERT INTO users (email) VALUES ($1) -- params: ["jane@doe.com"]',
    "info COMMIT",
  ]);
});

test("setLakesLogger(null) silences the library", () => {
  setLakesLogger(null);
  expect(() => lakesLogger().info("nothing")).not.toThrow();
  expect(lakesLogger()).not.toBeInstanceOf(ConsoleLogger);
});
