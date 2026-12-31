import { afterEach, beforeEach, expect, test } from "bun:test";
import { JoinableQueryBuilder } from "../src/database/lakes/builder/query-joins";
import { QueryBuilder } from "../src/database/lakes/builder/query-builder";
import { DB } from "../src/database/lakes/models/table";
import { LakesPool } from "../src/database/lakes/pools/lakes-pool";

process.env.DB_DRIVER = "pgsql";

interface Stock { id: number; sku: string; quantity: number }
interface Order { id: number; userId: number; status: string }
interface User { id: number; email: string }
interface Schema { user: User }

const sql = (text: string) => text.replace(/\s+/g, " ").trim();

// ---- the SQL ----

test("lockForUpdate() and sharedLock() end the SELECT with FOR UPDATE / FOR SHARE, after LIMIT and OFFSET", () => {
  const update = new QueryBuilder<Stock>("stocks").where("sku", "A1").orderBy("id").limit(5).offset(10).lockForUpdate().build();
  expect(sql(update.sql)).toBe("SELECT * FROM stocks WHERE sku = $1 ORDER BY id ASC LIMIT 5 OFFSET 10 FOR UPDATE");
  expect(update.params).toEqual(["A1"]);

  const share = new QueryBuilder<Stock>("stocks").where("id", 3).sharedLock().build();
  expect(sql(share.sql)).toBe("SELECT * FROM stocks WHERE id = $1 FOR SHARE");
});

test("noWait gives NOWAIT, skipLocked SKIP LOCKED; both together are refused", () => {
  expect(sql(new QueryBuilder<Stock>("stocks").lockForUpdate({ noWait: true }).build().sql)).toBe("SELECT * FROM stocks FOR UPDATE NOWAIT");
  expect(sql(new QueryBuilder<Stock>("stocks").limit(10).lockForUpdate({ skipLocked: true }).build().sql))
    .toBe("SELECT * FROM stocks LIMIT 10 FOR UPDATE SKIP LOCKED");
  expect(sql(new QueryBuilder<Stock>("stocks").sharedLock({ skipLocked: true }).build().sql)).toBe("SELECT * FROM stocks FOR SHARE SKIP LOCKED");

  expect(() => new QueryBuilder<Stock>("stocks").lockForUpdate({ noWait: true, skipLocked: true }))
    .toThrow("give noWait or skipLocked, not both");
});

test("with joins only the query's own table is locked, unless of names the tables", () => {
  const left = new JoinableQueryBuilder<Order, Schema>("orders").leftJoin("user", "userId", "id").lockForUpdate().build();
  expect(sql(left.sql)).toBe("SELECT *, orders.* FROM orders LEFT JOIN users ON orders.user_id = users.id FOR UPDATE OF orders");

  const both = new JoinableQueryBuilder<Order, Schema>("orders").innerJoin("user", "userId", "id")
    .lockForUpdate({ of: ["orders", "users"], noWait: true }).build();
  expect(sql(both.sql)).toBe("SELECT *, orders.* FROM orders INNER JOIN users ON orders.user_id = users.id FOR UPDATE OF orders, users NOWAIT");

  // a lock asked before the join still covers the query's table only
  const before = new JoinableQueryBuilder<Order, Schema>("orders").sharedLock().leftJoin("user", "userId", "id").build();
  expect(sql(before.sql)).toEndWith("FOR SHARE OF orders");
});

test("a table name in of is checked like any name in the SQL", () => {
  expect(() => new QueryBuilder<Stock>("stocks").lockForUpdate({ of: ["stocks; DROP TABLE x"] })).toThrow("is not a valid table name");
});

test("groupBy() and aggregates can't be locked", () => {
  const grouped = new QueryBuilder<Stock>("stocks").selectCount("total").groupBy("sku").lockForUpdate();
  expect(() => grouped.build()).toThrow("can't be used with groupBy() or selectCount()");

  const summed = new QueryBuilder<Stock>("stocks").selectSum("quantity", "units").sharedLock();
  expect(() => summed.build()).toThrow("sharedLock() can't be used with groupBy()");
});

test("the model shortcuts start a locked query", () => {
  const stocks = DB.table<Stock>("stocks");
  expect(sql(stocks.lockForUpdate().where("sku", "A1").build().sql)).toBe("SELECT * FROM stocks WHERE sku = $1 FOR UPDATE");
  expect(sql(stocks.sharedLock({ noWait: true }).build().sql)).toBe("SELECT * FROM stocks FOR SHARE NOWAIT");
});

// ---- where it runs: inside a transaction only, on its client ----

const pools = LakesPool as unknown as Map<string | undefined, unknown>;
const key = process.env.DATABASE_URL;
const original = pools.get(key);
let log: string[];

function record(where: string) {
  return async (text: string, params: unknown[] = []) => {
    log.push(`${where}: ${sql(text)}${params.length ? ` ${JSON.stringify(params)}` : ""}`);
    return { rows: text.includes("COUNT") ? [{ count: "2" }] : [{ id: 1, sku: "A1", quantity: 4 }], rowCount: 1 };
  };
}

beforeEach(() => {
  log = [];
  pools.set(key, { ending: false, query: record("pool"), connect: async () => ({ query: record("client"), release: () => {} }) });
});
afterEach(() => {
  if (original) pools.set(key, original); else pools.delete(key);
});

test("a locked read outside a transaction is refused before anything is sent", async () => {
  const stocks = DB.table<Stock>("stocks");

  await expect(stocks.where("sku", "A1").lockForUpdate().first()).rejects.toThrow(
    "lockForUpdate() locks rows until the transaction ends, and no transaction is open here",
  );
  await expect(stocks.sharedLock().count()).rejects.toThrow("sharedLock() locks rows until the transaction ends");
  expect(log).toEqual([]);

  // a plain read still runs anywhere
  await stocks.where("sku", "A1").first();
  expect(log).toEqual([`pool: SELECT * FROM stocks WHERE sku = $1 LIMIT 1 ["A1"]`]);
});

test("inside DB.transaction() the locked read and the write run on the transaction's client", async () => {
  const stocks = DB.table<Stock>("stocks");

  await DB.transaction(async () => {
    const item = await stocks.where("sku", "A1").lockForUpdate().first();
    await stocks.where("sku", "A1").update({ quantity: item!.quantity - 1 });
  });

  expect(log).toEqual([
    "client: BEGIN",
    `client: SELECT * FROM stocks WHERE sku = $1 LIMIT 1 FOR UPDATE ["A1"]`,
    `client: UPDATE stocks SET quantity = $2 WHERE sku = $1 RETURNING stocks.* ["A1",3]`,
    "client: COMMIT",
  ]);
});

test("count() and exists() with a lock lock the rows in a subquery and count them outside it", async () => {
  const stocks = DB.table<Stock>("stocks");

  const total = await DB.transaction(() => stocks.where("quantity", ">", 0).lockForUpdate().count());

  expect(total).toBe(2);
  expect(log[1]).toBe(`client: SELECT COUNT(*) FROM (SELECT 1 FROM stocks WHERE quantity > $1 FOR UPDATE) AS lakes_locked [0]`);
});

test("after DB.beginTransaction() the locked read runs in the transaction; after DB.commit() it is refused again", async () => {
  const stocks = DB.table<Stock>("stocks");

  await DB.beginTransaction();
  await stocks.where("id", 1).sharedLock().first();
  await DB.commit();

  expect(log.slice(0, 3)).toEqual(["client: BEGIN", `client: SELECT * FROM stocks WHERE id = $1 LIMIT 1 FOR SHARE [1]`, "client: COMMIT"]);
  await expect(stocks.where("id", 1).sharedLock().first()).rejects.toThrow("no transaction is open here");
});
