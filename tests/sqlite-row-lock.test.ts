import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CreateTableBuilder } from "../src/database/lakes/builder/query-schema";
import { LakesPool } from "../src/database/lakes/pools/lakes-pool";
import { DB } from "../src/database/lakes/models/table";

interface Stock { id?: number; sku: string; quantity: number }

const folder = mkdtempSync(path.join(tmpdir(), "lakesorm-row-lock-"));
let file = 0;
const savedWaitTime = process.env.CONNECTION_WAIT_TIME;
const stocks = DB.table<Stock>("stocks");

beforeAll(() => {
  delete process.env.CONNECTION_WAIT_TIME;
  (LakesPool as unknown as { pools: Map<unknown, unknown> }).pools.clear();
});
beforeEach(async () => {
  LakesPool.forgetWrites();
  LakesPool.useDatabaseConfig({ driver: "sqlite", writes: [{ file: path.join(folder, `test-${++file}.db`) }] });
  await new CreateTableBuilder<Stock>("stocks")
    .addColumn("id", "SERIAL", { primaryKey: true })
    .addColumn("sku", "VARCHAR(20)", { unique: true })
    .addColumn("quantity", "INTEGER")
    .execute();
  await stocks.insert([{ sku: "A1", quantity: 5 }, { sku: "B2", quantity: 0 }]);
});
afterEach(async () => {
  await DB.disconnect();
  LakesPool.resetDatabaseConfig();
});
afterAll(() => {
  if (savedWaitTime !== undefined) process.env.CONNECTION_WAIT_TIME = savedWaitTime;
  rmSync(folder, { recursive: true, force: true });
});

test("SQLite adds no lock clause: its transaction already holds the database for writing", () => {
  expect(stocks.where("sku", "A1").lockForUpdate({ noWait: true }).build().sql).toBe("SELECT * FROM stocks WHERE sku = $1");
  expect(stocks.sharedLock({ skipLocked: true }).build().sql).toBe("SELECT * FROM stocks");
});

test("a locked read runs inside a transaction; outside one it is refused, as on PostgreSQL", async () => {
  await expect(stocks.where("sku", "A1").lockForUpdate().first()).rejects.toThrow("no transaction is open here");

  const left = await DB.transaction(async () => {
    const item = await stocks.where("sku", "A1").lockForUpdate().first();
    await stocks.where("sku", "A1").update({ quantity: item!.quantity - 1 });
    return (await stocks.where("quantity", ">", 0).lockForUpdate({ skipLocked: true }).count());
  });

  expect(left).toBe(1);
  expect((await stocks.where("sku", "A1").first())!.quantity).toBe(4);
});

test("a write from elsewhere waits until the locking transaction commits, then sees its value", async () => {
  const order: string[] = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });

  const first = DB.transaction(async () => {
    const item = await stocks.where("sku", "A1").lockForUpdate().first();
    order.push("A read");
    await held;
    await stocks.where("sku", "A1").update({ quantity: item!.quantity - 1 });
    order.push("A wrote");
  });

  // B decrements too, outside A's transaction: it waits for A's COMMIT
  await Bun.sleep(20);
  const second = stocks.where("sku", "A1").update({ quantity: 0 }).then(() => order.push("B wrote"));
  await Bun.sleep(20);
  order.push("A commits");
  release();
  await Promise.all([first, second]);

  expect(order).toEqual(["A read", "A commits", "A wrote", "B wrote"]);
  expect((await stocks.where("sku", "A1").first())!.quantity).toBe(0);
});

test("with() and { related: true } on SQLite: the parents and their relations load inside the transaction", async () => {
  interface Move { id?: number; stockId: number; amount: number }
  await new CreateTableBuilder<Move>("moves")
    .addColumn("id", "SERIAL", { primaryKey: true })
    .addColumn("stockId", "INTEGER")
    .addColumn("amount", "INTEGER")
    .execute();
  const moves = DB.table<Move>("moves");
  await moves.insert([{ stockId: 1, amount: 3 }, { stockId: 1, amount: 2 }]);

  const loaded = await DB.transaction(() =>
    stocks.selectWithQuery()
      .withOnly({ targetModel: moves, foreignKey: "stockId", type: "many" } as any)
      .where("sku", "A1").lockForUpdate({ related: true }).first());

  expect(loaded.moves.map((m: Move) => m.amount)).toEqual([3, 2]);
});
