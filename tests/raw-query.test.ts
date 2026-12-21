import { afterEach, expect, test } from "bun:test";
import { DB } from "../src/database/lakes/models/table";
import { Database } from "../src/database/lakes/builder/database";

process.env.DB_CONNECTION = "pgsql";

type Seen = { sql: string; params: unknown[] }[];

// DB.rawQuery() makes its own builder: the shared pool for DATABASE_URL is replaced by one that records queries
const pools = (Database as unknown as { pools: Map<string | undefined, unknown> }).pools;
const key = process.env.DATABASE_URL;
const original = pools.get(key);

function fakePool(seen: Seen, rows: unknown[]) {
  pools.set(key, {
    ending: false,
    query: async (sql: string, params: unknown[]) => { seen.push({ sql, params }); return { rows, rowCount: rows.length }; },
  });
}

afterEach(() => {
  if (original) pools.set(key, original); else pools.delete(key);
});

test("DB.rawQuery() runs the SQL with its params and returns camelCase rows", async () => {
  const seen: Seen = [];
  fakePool(seen, [{ user_id: 1, total_spent: "300" }]);

  const rows = await DB.rawQuery<{ userId: number; totalSpent: string }>(
    "SELECT user_id, SUM(price) AS total_spent FROM orders WHERE status = $1 GROUP BY user_id",
    ["paid"],
  );

  expect(rows).toEqual([{ userId: 1, totalSpent: "300" }]);
  expect(seen).toEqual([{
    sql: "SELECT user_id, SUM(price) AS total_spent FROM orders WHERE status = $1 GROUP BY user_id",
    params: ["paid"],
  }]);
});

test("params are optional, and a statement without rows gives []", async () => {
  const seen: Seen = [];
  fakePool(seen, []);

  expect(await DB.rawQuery("REFRESH MATERIALIZED VIEW monthly_totals")).toEqual([]);
  expect(seen).toEqual([{ sql: "REFRESH MATERIALIZED VIEW monthly_totals", params: [] }]);
});
