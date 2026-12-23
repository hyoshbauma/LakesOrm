import { afterEach, beforeEach, expect, test } from "bun:test";
import { DB } from "../src/database/lakes/models/table";
import { connections } from "../src/database/lakes/tools/connection";

process.env.DB_DRIVER = "pgsql";

interface User { readonly id?: number; email: string; role: string }

// the shared pool for DATABASE_URL is replaced by one that records where each query runs
const pools = connections as unknown as Map<string | undefined, unknown>;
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

// a transaction's client; queries outside a transaction go to pool.query()
function connection() {
  return { query: record("client"), release: (destroy?: unknown) => { released.push(destroy); } };
}

beforeEach(() => {
  log = [];
  released = [];
  failOn = undefined;
  pools.set(key, {
    ending: false,
    query: record("pool"),
    connect: async () => connection(),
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

// --- DB.beginTransaction() / DB.commit() / DB.rollBack() / DB.savePoint() ---------------------

test("DB.beginTransaction(): the queries after it run on one client until DB.commit(), then on the pool", async () => {
  const users = DB.table<User>("users");

  await DB.beginTransaction();
  await users.create({ email: "a@b.c", role: "vip" });
  await DB.rawQuery("UPDATE stats SET signups = signups + 1");
  await DB.commit();
  await DB.rawQuery("SELECT 1");

  expect(log).toEqual([
    "client: BEGIN",
    `client: INSERT INTO users (email, role) VALUES ($1, $2) RETURNING * ["a@b.c","vip"]`,
    "client: UPDATE stats SET signups = signups + 1",
    "client: COMMIT",
    "pool: SELECT 1",
  ]);
  expect(released).toEqual([undefined]);
});

test("DB.rollBack() ends the transaction with ROLLBACK and gives the client back", async () => {
  await DB.beginTransaction();
  await DB.rawQuery("DELETE FROM users WHERE id = $1", [1]);
  await DB.rollBack();
  await DB.rawQuery("SELECT 1");

  expect(log).toEqual([
    "client: BEGIN",
    "client: DELETE FROM users WHERE id = $1 [1]",
    "client: ROLLBACK",
    "pool: SELECT 1",
  ]);
  expect(released).toEqual([undefined]);
});

test("a DB.beginTransaction() inside another opens a level that the next commit() / rollBack() ends", async () => {
  await DB.beginTransaction();
  await DB.beginTransaction();
  await DB.rawQuery("INSERT INTO a DEFAULT VALUES");
  await DB.rollBack();                       // undoes only the inner level
  await DB.beginTransaction();
  await DB.rawQuery("INSERT INTO b DEFAULT VALUES");
  await DB.commit();                         // keeps it, transaction still open
  await DB.commit();

  expect(log).toEqual([
    "client: BEGIN",
    "client: SAVEPOINT lakes_savepoint_1",
    "client: INSERT INTO a DEFAULT VALUES",
    "client: ROLLBACK TO SAVEPOINT lakes_savepoint_1",
    "client: RELEASE SAVEPOINT lakes_savepoint_1",
    "client: SAVEPOINT lakes_savepoint_2",
    "client: INSERT INTO b DEFAULT VALUES",
    "client: RELEASE SAVEPOINT lakes_savepoint_2",
    "client: COMMIT",
  ]);
  expect(released).toEqual([undefined]);
});

test("DB.savePoint() marks a point that DB.rollBack(point) returns to, and the transaction stays open", async () => {
  await DB.beginTransaction();
  await DB.rawQuery("INSERT INTO a DEFAULT VALUES");
  const point = await DB.savePoint();
  await DB.rawQuery("INSERT INTO b DEFAULT VALUES");
  await DB.rollBack(point);
  await DB.rawQuery("INSERT INTO c DEFAULT VALUES");
  await DB.rollBack(point);                  // the point can be used again
  await expect(DB.rollBack("lakes_savepoint_9")).rejects.toThrow("no such savepoint");
  await DB.commit();

  expect(point).toBe("lakes_savepoint_1");
  expect(log).toEqual([
    "client: BEGIN",
    "client: INSERT INTO a DEFAULT VALUES",
    "client: SAVEPOINT lakes_savepoint_1",
    "client: INSERT INTO b DEFAULT VALUES",
    "client: ROLLBACK TO SAVEPOINT lakes_savepoint_1",
    "client: INSERT INTO c DEFAULT VALUES",
    "client: ROLLBACK TO SAVEPOINT lakes_savepoint_1",
    "client: COMMIT",
  ]);
});

test("a savepoint made inside a nested level ends with it", async () => {
  await DB.beginTransaction();
  await DB.beginTransaction();
  const point = await DB.savePoint();
  await DB.commit();                         // RELEASE of the level also removes the savepoint
  await expect(DB.rollBack(point)).rejects.toThrow("no such savepoint");
  await DB.rollBack();

  expect(log).toEqual([
    "client: BEGIN",
    "client: SAVEPOINT lakes_savepoint_1",
    "client: SAVEPOINT lakes_savepoint_2",
    "client: RELEASE SAVEPOINT lakes_savepoint_1",
    "client: ROLLBACK",
  ]);
});

test("commit(), rollBack() and savePoint() need an open transaction", async () => {
  await expect(DB.commit()).rejects.toThrow("DB.commit() without an open transaction");
  await expect(DB.rollBack()).rejects.toThrow("DB.rollBack() without an open transaction");
  await expect(DB.savePoint()).rejects.toThrow("DB.savePoint() without an open transaction");
  expect(log).toEqual([]);
});

test("inside DB.transaction(): commit() cannot end the callback's transaction; beginTransaction() opens a level", async () => {
  await DB.transaction(async () => {
    await expect(DB.commit()).rejects.toThrow("cannot end a DB.transaction()");
    await DB.beginTransaction();
    const point = await DB.savePoint();
    await DB.rollBack(point);
    await DB.commit();
  });

  expect(log).toEqual([
    "client: BEGIN",
    "client: SAVEPOINT lakes_savepoint_1",
    "client: SAVEPOINT lakes_savepoint_2",
    "client: ROLLBACK TO SAVEPOINT lakes_savepoint_2",
    "client: RELEASE SAVEPOINT lakes_savepoint_1",
    "client: COMMIT",
  ]);
});

test("a DB.transaction() after DB.beginTransaction() is a savepoint of it", async () => {
  await DB.beginTransaction();
  await expect(DB.transaction(async () => { await DB.rawQuery("INSERT INTO a DEFAULT VALUES"); throw new Error("no"); })).rejects.toThrow("no");
  await DB.commit();

  expect(log).toEqual([
    "client: BEGIN",
    "client: SAVEPOINT lakes_savepoint_1",
    "client: INSERT INTO a DEFAULT VALUES",
    "client: ROLLBACK TO SAVEPOINT lakes_savepoint_1",
    "client: COMMIT",
  ]);
});

test("a failed COMMIT still ends the transaction and destroys the client", async () => {
  failOn = "COMMIT";
  await DB.beginTransaction();
  await expect(DB.commit()).rejects.toThrow("failed: COMMIT");
  await DB.rawQuery("SELECT 1");

  expect(log.at(-1)).toBe("pool: SELECT 1");
  // release(true): it may still be inside the transaction, so it is closed, not lent again
  expect(released).toEqual([true]);
});

test("two requests served at once: only the one that called DB.beginTransaction() runs in it", async () => {
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/tx") {
        await DB.beginTransaction();
        await Bun.sleep(20);
        await DB.rawQuery("INSERT INTO a DEFAULT VALUES");
        await DB.commit();
      } else {
        await Bun.sleep(10);
        await DB.rawQuery("SELECT 1");
      }
      return new Response("ok");
    },
  });

  try {
    const base = `http://localhost:${server.port}`;
    await Promise.all([fetch(`${base}/tx`), fetch(`${base}/other`)]);
  } finally {
    server.stop(true);
  }

  expect(log).toEqual([
    "client: BEGIN",
    "pool: SELECT 1",
    "client: INSERT INTO a DEFAULT VALUES",
    "client: COMMIT",
  ]);
});

test("DB.commit() inside a DB.transaction() nested in DB.beginTransaction() is refused; the outer transaction stays open", async () => {
  await DB.beginTransaction();
  await expect(DB.transaction(async () => {
    await DB.rawQuery("INSERT 1");
    await DB.commit();
  })).rejects.toThrow("inside a DB.transaction() callback");
  await DB.rollBack();

  expect(log).toEqual([
    "client: BEGIN",
    "client: SAVEPOINT lakes_savepoint_1",
    "client: INSERT 1",
    "client: ROLLBACK TO SAVEPOINT lakes_savepoint_1",
    "client: ROLLBACK",
  ]);
  expect(released).toHaveLength(1);
});

test("a DB.beginTransaction() made inside a DB.transaction() callback can still be committed there", async () => {
  await DB.transaction(async () => {
    await DB.beginTransaction();
    await DB.rawQuery("INSERT 2");
    await DB.commit();
  });

  expect(log).toEqual([
    "client: BEGIN",
    "client: SAVEPOINT lakes_savepoint_1",
    "client: INSERT 2",
    "client: RELEASE SAVEPOINT lakes_savepoint_1",
    "client: COMMIT",
  ]);
});

test("a COMMIT that fails is a QueryError with its SQLSTATE, so the application can retry on 40001", async () => {
  const { QueryError } = await import("../src/database/lakes/tools/lakes-error");
  const serialization = Object.assign(new Error("could not serialize access due to concurrent update"), { code: "40001", severity: "ERROR" });
  pools.set(key, {
    ending: false,
    query: record("pool"),
    connect: async () => ({
      query: async (sql: string) => { if (sql === "COMMIT") throw serialization; return { rows: [], rowCount: 0 }; },
      release: (destroy?: unknown) => { released.push(destroy); },
    }),
  });

  const error = await DB.transaction(async () => { await DB.rawQuery("UPDATE accounts SET credit = 0"); }).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(QueryError);
  expect((error as { code?: string }).code).toBe("40001");
});
