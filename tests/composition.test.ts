import { afterEach, expect, test } from "bun:test";
import { LakesPool } from "../src/database/lakes/pools/lakes-pool";
import { RowMapper } from "../src/database/lakes/hydrator/row-mapper";
import { LakesHydrator } from "../src/database/lakes/hydrator/lakes-hydrator";
import { LakesCrypto } from "../src/database/lakes/tools/lakes-crypto";
import { LakesNamingStrategy } from "../src/database/lakes/hydrator/lakes-naming";
import { TransactionBuilder } from "../src/database/lakes/builder/query-transaction";
import { QueryBuilder } from "../src/database/lakes/builder/query-builder";
import { DB } from "../src/database/lakes/models/table";
import { ConsoleLogger, lakesLogger, setLakesLogger } from "../src/database/lakes/tools/lakes-logger";
import type { LakesLogger } from "../src/database/lakes/interfaces/logger";

process.env.DB_DRIVER = "pgsql";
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

test("LakesNamingStrategy turns camelCase into snake_case and back", () => {
  const names = new LakesNamingStrategy();
  expect(names.toSnake("firstName")).toBe("first_name");
  expect(names.toSnake("first_name")).toBe("first_name");
  expect(names.toCamel("order_item_id")).toBe("orderItemId");
});

test("RowMapper writes snake_case with encrypted columns, and reads them back", () => {
  process.env.APP_KEY = KEY;
  const mapper = new RowMapper({ values: ["phone"], ids: ["user_id"] });

  const stored = mapper.toDatabase({ firstName: "Jane", phone: "0812", userId: 7 });
  expect(stored.first_name).toBe("Jane");
  expect(stored.phone).not.toBe("0812");
  expect(stored.user_id).not.toBe(7);

  expect(mapper.fromDatabase(stored)).toEqual({ firstName: "Jane", phone: "0812", userId: "7" });
  expect(mapper.fromDatabaseList([{ meta: { created_by: 1 } }])).toEqual([{ meta: { createdBy: 1 } }]);
});

test("LakesHydrator is made of a LakesNamingStrategy and a RowMapper", () => {
  process.env.APP_KEY = KEY;
  let encrypted = { values: [] as string[], ids: [] as string[] };
  const hydrator = new LakesHydrator(() => encrypted);

  expect(hydrator.naming).toBeInstanceOf(LakesNamingStrategy);
  expect(hydrator.rows).toBeInstanceOf(RowMapper);
  expect(hydrator.camelToSnakeCase("firstName")).toBe("first_name");

  // the encrypted columns are read on every use
  encrypted = { values: ["phone"], ids: [] };
  const stored = hydrator.convertKeysToSnakeCase({ firstName: "Jane", phone: "0812" });
  expect(stored.first_name).toBe("Jane");
  expect(stored.phone).not.toBe("0812");
  expect(hydrator.hydrate(stored)).toEqual({ firstName: "Jane", phone: "0812" });
  expect(hydrator.hydrateAll([{ created_by: 1 }])).toEqual([{ createdBy: 1 }]);
});

test("LakesHydrator encrypts and decrypts columns and ids with the APP_KEY of the environment", () => {
  process.env.APP_KEY = KEY;
  const hydrator = new LakesHydrator();

  expect(hydrator.cipher()).toBe(LakesCrypto.fromEnv());

  const stored = hydrator.dbEncryption("0812");
  expect(stored).not.toBe("0812");
  expect(hydrator.decryptValue(stored)).toBe("0812");

  const id = hydrator.encryptId(7);
  expect(id).toBe(LakesCrypto.encryptId(7));
  expect(hydrator.decryptId(id)).toBe("7");
});

test("LakesCrypto derives each APP_KEY once, and fromEnv() uses the APP_KEY of the environment", () => {
  const other = Buffer.alloc(32, 9).toString("base64");
  expect(LakesCrypto.forKey(KEY)).toBe(LakesCrypto.forKey(KEY));
  expect(LakesCrypto.forKey(KEY)).not.toBe(LakesCrypto.forKey(other));

  process.env.APP_KEY = KEY;
  expect(LakesCrypto.fromEnv()).toBe(LakesCrypto.forKey(KEY));
  expect(LakesCrypto.decryptColumn(LakesCrypto.encryptColumn("0812"))).toBe("0812");
  expect(LakesCrypto.decryptId(LakesCrypto.encryptId(7))).toBe("7");
  expect(LakesCrypto.encryptId(7)).toBe(LakesCrypto.encryptId(7));
  expect(LakesCrypto.encryptColumn(null as unknown as string)).toBeNull();
  expect(LakesCrypto.decryptId(42)).toBe(42);
});

test("LakesPool keeps one pool per connection string and closeAll() ends them", async () => {
  const key = process.env.DATABASE_URL;
  const saved = LakesPool.get(key);
  LakesPool.delete(key);
  const a = fakePool(), b = fakePool();
  LakesPool.set("postgres://a", a as any);
  LakesPool.set("postgres://b", b as any);
  try {
    expect(LakesPool.pool("postgres://a")).toBe(LakesPool.get("postgres://a")!);
    await LakesPool.closeAll();

    expect([a.ended, b.ended]).toEqual([1, 1]);
    expect(LakesPool.get("postgres://a")).toBeUndefined();
  } finally {
    if (saved) LakesPool.set(key, saved);
  }
});

test("DB.disconnect() ends the shared pools", async () => {
  const key = process.env.DATABASE_URL;
  const saved = LakesPool.get(key);
  const pool = fakePool();
  LakesPool.set(key, pool as any);
  try {
    await DB.disconnect();
    expect(pool.ended).toBe(1);
  } finally {
    if (saved && !saved.ending) LakesPool.set(key, saved);
  }
});

// runs `check` with `pool` as the pool of DATABASE_URL, then puts the previous one back
async function withPool(pool: unknown, check: () => unknown) {
  const key = process.env.DATABASE_URL;
  const saved = LakesPool.get(key);
  LakesPool.set(key, pool as any);
  try {
    await check();
  } finally {
    if (saved) LakesPool.set(key, saved); else LakesPool.delete(key);
  }
}

test("a LakesPool connection sends queries on the pool of DATABASE_URL", async () => {
  const sent: string[] = [];
  await withPool({ ending: false, query: async (sql: string) => { sent.push(sql); return { rows: [{ one: 1 }] }; } }, async () => {
    const connection = new LakesPool();
    expect(await connection.firstRow({ sql: "SELECT 1 AS one", params: [] })).toEqual({ one: 1 });
  });
  expect(sent).toEqual(["SELECT 1 AS one"]);
});

test("the driver comes from .env and can be read, not replaced; no key is exposed", () => {
  const builder = new QueryBuilder("users");
  expect(builder.driver).toBe("pgsql");
  expect((builder as any).appKey).toBeUndefined();
  expect(() => { (builder as any).driver = "mysql"; }).toThrow();
});

test("queries reuse the pool's open connections", async () => {
  const sent: string[] = [];
  await withPool({
    ending: false,
    query: async (sql: string) => { sent.push(sql); return { rows: [{ one: 1 }] }; },
    connect: async () => { throw new Error("a query does not take a client of its own"); },
  }, async () => {
    const connection = new LakesPool();
    expect(await connection.firstRow({ sql: "SELECT 1 AS one", params: [] })).toEqual({ one: 1 });
  });
  expect(sent).toEqual(["SELECT 1 AS one"]);
});

test("the library's messages go to the logger set with setLakesLogger()", async () => {
  const logger = recording();
  setLakesLogger(logger);

  const key = process.env.DATABASE_URL;
  const saved = LakesPool.get(key);
  LakesPool.set(key, { connect: async () => ({ query: async () => ({ rows: [] }), release() {} }) } as any);

  const tx = new TransactionBuilder();
  try {
    await tx.begin();
  } finally {
    if (saved) LakesPool.set(key, saved); else LakesPool.delete(key);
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

test("RowMapper leaves Buffers (bytea) as they are, and doesn't decrypt a key inside a JSON value", () => {
  process.env.APP_KEY = KEY;
  const mapper = new RowMapper({ values: ["phone"], ids: [] });
  const blob = Buffer.from("ab");

  const row = mapper.fromDatabase({ data_blob: blob, settings: { phone: "visible" } }) as { dataBlob: unknown; settings: unknown };
  expect(Buffer.isBuffer(row.dataBlob)).toBe(true);
  expect(row.settings).toEqual({ phone: "visible" });
});

test("a plain uuid in an encrypted id column (the id of a joined table) is left as it is", () => {
  process.env.APP_KEY = KEY;
  const uuid = "3b241101-e2bb-4255-8caf-4136c566a962";
  expect(new RowMapper({ values: [], ids: ["id"] }).fromDatabase({ id: uuid })).toEqual({ id: uuid });
});

test("an encrypted column takes a string: another value is a LakesError that says to convert it", () => {
  process.env.APP_KEY = KEY;
  const mapper = new RowMapper({ values: ["phone"], ids: [] });
  expect(() => mapper.toDatabase({ phone: 42 })).toThrow("an encrypted column takes a string, not a number");
  expect(() => mapper.toDatabase({ phone: new Date() })).toThrow("not a Date");
});
