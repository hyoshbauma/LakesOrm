import { afterEach, beforeEach, expect, test } from "bun:test";
import { DB } from "../src/database/lakes/models/table";
import { Database } from "../src/database/lakes/builder/database";

process.env.DB_CONNECTION = "pgsql";

interface User { readonly id?: number; email: string; role: string }

// the shared pool for DATABASE_URL is replaced by one that records where each query runs
const pools = (Database as unknown as { pools: Map<string | undefined, unknown> }).pools;
const key = process.env.DATABASE_URL;
const original = pools.get(key);

let log: string[];
let released: unknown[];
let failOn: string | undefined;

function record(where: string) {
  return async (sql: string, params: unknown[] = []) => {
    log.push(`${where}: ${sql.replace(/\s+/g, " ").trim()}${params.length ? ` ${JSON.stringify(params)}` : ""}`);
    if (failOn && sql.includes(failOn)) throw new Error(`failed: ${failOn}`);
    return { rows: [{ id: 1, email: "a@b.c", role: "vip" }], rowCount: 1 };
  };
}

beforeEach(() => {
  log = [];
  released = [];
  failOn = undefined;
  pools.set(key, {
    ending: false,
    query: record("pool"),
    connect: async () => ({ query: record("client"), release: (error?: unknown) => { released.push(error); } }),
  });
});

afterEach(() => {
  if (original) pools.set(key, original); else pools.delete(key);
});

test("every query inside the callback runs on one client, between BEGIN and COMMIT", async () => {
  const users = DB.table<User>("users");

  const result = await DB.transaction(async () => {
    const user = await users.create({ email: "a@b.c", role: "vip" });
    await DB.rawQuery("UPDATE stats SET signups = signups + 1");
    await users.where("id", 1).update({ role: "admin" });
    return user;
  });

  expect(result as unknown).toEqual({ id: 1, email: "a@b.c", role: "vip" });
  expect(log).toEqual([
    "client: BEGIN",
    `client: INSERT INTO users (email, role) VALUES ($1, $2) RETURNING * ["a@b.c","vip"]`,
    "client: UPDATE stats SET signups = signups + 1",
    `client: UPDATE users SET role = $2 WHERE id = $1 RETURNING users.* [1,"admin"]`,
    "client: COMMIT",
  ]);
  expect(released).toEqual([undefined]);

  // outside a transaction, queries go to the pool again
  await DB.rawQuery("SELECT 1");
  expect(log.at(-1)).toBe("pool: SELECT 1");
});

test("an error rolls everything back and is thrown again", async () => {
  failOn = "orders";

  const run = DB.transaction(async () => {
    await DB.rawQuery("INSERT INTO users (email) VALUES ($1)", ["a@b.c"]);
    await DB.rawQuery("INSERT INTO orders (user_id) VALUES ($1)", [1]);
  });

  expect(run).rejects.toThrow("failed: orders");
  await run.catch(() => {});
  expect(log).toEqual([
    "client: BEGIN",
    `client: INSERT INTO users (email) VALUES ($1) ["a@b.c"]`,
    `client: INSERT INTO orders (user_id) VALUES ($1) [1]`,
    "client: ROLLBACK",
  ]);
  expect(released).toEqual([undefined]);
});

test("a nested DB.transaction() is a savepoint: its failure only undoes its own queries", async () => {
  await DB.transaction(async () => {
    await DB.rawQuery("INSERT INTO users (email) VALUES ($1)", ["a@b.c"]);

    await DB.transaction(async () => {
      await DB.rawQuery("UPDATE stats SET signups = signups + 1");
    });

    failOn = "audit";
    await DB.transaction(async () => {
      await DB.rawQuery("INSERT INTO audit (event) VALUES ($1)", ["signup"]);
    }).catch(() => {});   // the outer transaction goes on
    failOn = undefined;
  });

  expect(log).toEqual([
    "client: BEGIN",
    `client: INSERT INTO users (email) VALUES ($1) ["a@b.c"]`,
    "client: SAVEPOINT lakes_savepoint_1",
    "client: UPDATE stats SET signups = signups + 1",
    "client: RELEASE SAVEPOINT lakes_savepoint_1",
    "client: SAVEPOINT lakes_savepoint_2",
    `client: INSERT INTO audit (event) VALUES ($1) ["signup"]`,
    "client: ROLLBACK TO SAVEPOINT lakes_savepoint_2",
    "client: COMMIT",
  ]);
});

test("a query started inside the callback but not awaited fails once the transaction has ended", async () => {
  let late: Promise<unknown> | undefined;

  await DB.transaction(async () => {
    late = new Promise(resolve => setTimeout(resolve, 5)).then(() => DB.rawQuery("SELECT 1"));
  });

  expect(late!).rejects.toThrow("a query ran after its DB.transaction() ended");
  await late!.catch(() => {});
  expect(log).toEqual(["client: BEGIN", "client: COMMIT"]);

  // a new transaction from there still works: it gets its own client
  log = [];
  await DB.transaction(async () => { await DB.rawQuery("SELECT 2"); });
  expect(log).toEqual(["client: BEGIN", "client: SELECT 2", "client: COMMIT"]);
});
