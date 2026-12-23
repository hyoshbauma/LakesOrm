import { expect, spyOn, test } from "bun:test";
import { TransactionBuilder } from "../src/database/lakes/builder/query-transaction";
import { DB } from "../src/database/lakes/models/table";
import { connections } from "../src/database/lakes/tools/connection";

process.env.DB_DRIVER = "pgsql";

// the builder logs its progress; keep the test output readable
const printed: string[] = [];
spyOn(console, "log").mockImplementation((line?: unknown) => { printed.push(String(line)); });
spyOn(console, "error").mockImplementation(() => {});

// stands in for pg.Pool and counts what the transaction does with it
function fakePool(options: { failRollback?: boolean; failOn?: string } = {}) {
  const state = { connects: 0, releases: 0, releaseErrors: [] as unknown[], statements: [] as string[] };
  const client = {
    query: async (query: string | { text: string }) => {
      const sql = typeof query === "string" ? query : query.text;
      state.statements.push(sql);
      if (sql === "ROLLBACK" && options.failRollback) throw new Error("connection lost");
      if (options.failOn && sql === options.failOn) throw new Error(`failed: ${sql}`);
      return { rows: [] };
    },
    release: (error?: unknown) => { state.releases++; state.releaseErrors.push(error); },
  };
  return { state, pool: { connect: async () => { state.connects++; return client; } } };
}

// a TransactionBuilder is never given a pool: it takes the pool of DATABASE_URL, here a fake one
class Tx extends TransactionBuilder {
  constructor(pool: unknown) { super(); connections.set(process.env.DATABASE_URL, pool as any); }
}

test("a committed transaction uses one client and releases it", async () => {
  const { state, pool } = fakePool();
  const tx = new Tx(pool);
  await tx.begin();
  tx.addOperation(async (client) => { await client.query("INSERT 1"); });

  expect(await tx.commit()).toEqual({ success: true, message: "Transaction completed." });
  expect(state.statements).toEqual(["BEGIN", "INSERT 1", "COMMIT"]);
  expect(state.connects).toBe(1);
  expect(state.releases).toBe(1);
});

test("a failing operation rolls back, releases the client and rejects", async () => {
  const { state, pool } = fakePool();
  const tx = new Tx(pool);
  await tx.begin();
  tx.addOperation(async () => { throw new Error("boom"); });

  await expect(tx.commit()).rejects.toThrow("boom");
  expect(state.statements).toEqual(["BEGIN", "ROLLBACK"]);
  expect(state.connects).toBe(1);
  expect(state.releases).toBe(1);
});

test("a builder can run a second transaction on a new client", async () => {
  const { state, pool } = fakePool();
  const tx = new Tx(pool);
  for (const n of [1, 2]) {
    await tx.begin();
    tx.addOperation(async (client) => { await client.query(`INSERT ${n}`); });
    await tx.commit();
  }

  expect(state.connects).toBe(2);
  expect(state.releases).toBe(2);
});

test("begin() takes no connection: code that throws before commit() leaves none out of the pool", async () => {
  const { state, pool } = fakePool();
  const tx = new Tx(pool);
  await tx.begin();
  tx.addOperation(async (client) => { await client.query("INSERT 1"); });

  expect(state.connects).toBe(0);
});

test("calling begin() twice keeps one client", async () => {
  const { state, pool } = fakePool();
  const tx = new Tx(pool);
  await tx.begin();
  await tx.begin();
  await tx.commit();

  expect(state.connects).toBe(1);
  expect(state.releases).toBe(1);
});

test("a client whose ROLLBACK failed is closed instead of going back to the pool", async () => {
  const { state, pool } = fakePool({ failRollback: true });
  const tx = new Tx(pool);
  await tx.begin();
  tx.addOperation(async () => { throw new Error("boom"); });

  await expect(tx.commit()).rejects.toThrow("boom");
  expect(state.releases).toBe(1);
  // release(true): pg-pool closes the connection instead of lending it again
  expect(state.releaseErrors[0]).toBe(true);
});

test("a TransactionBuilder is committed: only query builders have execute()", () => {
  const tx = new Tx(fakePool().pool);
  expect(typeof tx.commit).toBe("function");
  expect((tx as any).execute).toBeUndefined();
});

test("savePoint(): a failure after it undoes only the later operations, commits the earlier ones, and still throws", async () => {
  const { state, pool } = fakePool();
  const tx = new Tx(pool);
  await tx.begin();
  tx.addOperation(async (client) => { await client.query("INSERT user"); })
    .savePoint()
    .addOperation(async (client) => { await client.query("INSERT audit"); throw new Error("audit failed"); })
    .addOperation(async (client) => { await client.query("never runs"); });

  await expect(tx.commit()).rejects.toThrow("audit failed");
  expect(state.statements).toEqual([
    "BEGIN",
    "INSERT user",
    "SAVEPOINT lakes_savepoint_1",
    "INSERT audit",
    "ROLLBACK TO SAVEPOINT lakes_savepoint_1",
    "COMMIT",
  ]);
  expect(state.releases).toBe(1);
  expect(state.releaseErrors).toEqual([undefined]);
});

test("with several savepoints, the work up to the last one reached is kept", async () => {
  const { state, pool } = fakePool();
  const tx = new Tx(pool);
  await tx.begin();
  tx.addOperation(async (c) => { await c.query("A"); }).savePoint()
    .addOperation(async (c) => { await c.query("B"); }).savePoint()
    .addOperation(async () => { throw new Error("C failed"); });

  await expect(tx.commit()).rejects.toThrow("C failed");
  expect(state.statements).toEqual([
    "BEGIN", "A", "SAVEPOINT lakes_savepoint_1", "B", "SAVEPOINT lakes_savepoint_2",
    "ROLLBACK TO SAVEPOINT lakes_savepoint_2", "COMMIT",
  ]);
});

test("a failure before the first savepoint rolls back everything", async () => {
  const { state, pool } = fakePool();
  const tx = new Tx(pool);
  await tx.begin();
  tx.addOperation(async () => { throw new Error("boom"); }).savePoint().addOperation(async (c) => { await c.query("B"); });

  await expect(tx.commit()).rejects.toThrow("boom");
  expect(state.statements).toEqual(["BEGIN", "ROLLBACK"]);
});

test("without a failure, savepoints change nothing but the SQL sent", async () => {
  const { state, pool } = fakePool();
  const tx = new Tx(pool);
  await tx.begin();
  tx.addOperation(async (c) => { await c.query("A"); }).savePoint().addOperation(async (c) => { await c.query("B"); });

  expect(await tx.commit()).toEqual({ success: true, message: "Transaction completed." });
  expect(state.statements).toEqual(["BEGIN", "A", "SAVEPOINT lakes_savepoint_1", "B", "COMMIT"]);
});

test("a failed COMMIT rolls back everything, even after a savepoint", async () => {
  const { state, pool } = fakePool({ failOn: "COMMIT" });
  const tx = new Tx(pool);
  await tx.begin();
  tx.addOperation(async (c) => { await c.query("A"); }).savePoint();

  await expect(tx.commit()).rejects.toThrow("failed: COMMIT");
  expect(state.statements).toEqual(["BEGIN", "A", "SAVEPOINT lakes_savepoint_1", "COMMIT", "ROLLBACK"]);
});

test("if keeping the earlier work fails, everything is rolled back and the operation's error is thrown", async () => {
  const { state, pool } = fakePool({ failOn: "ROLLBACK TO SAVEPOINT lakes_savepoint_1" });
  const tx = new Tx(pool);
  await tx.begin();
  tx.addOperation(async (c) => { await c.query("A"); }).savePoint().addOperation(async () => { throw new Error("B failed"); });

  await expect(tx.commit()).rejects.toThrow("B failed");
  expect(state.statements).toEqual(["BEGIN", "A", "SAVEPOINT lakes_savepoint_1", "ROLLBACK TO SAVEPOINT lakes_savepoint_1", "ROLLBACK"]);
});

test("savePoint() needs begin(), and savepoint names start again for the next transaction", async () => {
  const { state, pool } = fakePool();
  const tx = new Tx(pool);
  expect(() => tx.savePoint()).toThrow("Transaction must be started before adding a savepoint.");

  for (const n of [1, 2]) {
    await tx.begin();
    tx.savePoint();
    await tx.commit();
  }
  expect(state.statements).toEqual(["BEGIN", "SAVEPOINT lakes_savepoint_1", "COMMIT", "BEGIN", "SAVEPOINT lakes_savepoint_1", "COMMIT"]);
});

test("build() prints the SQL commit() would send, line by line, and returns the same lines", async () => {
  const { state, pool } = fakePool();
  const tx = new Tx(pool);
  await tx.begin();
  tx.addOperation(async (c) => { await c.query("INSERT INTO users (email) VALUES ($1) RETURNING *", ["john@doe.com"]); })
    .savePoint()
    .addOperation(async (c) => {
      await c.query("INSERT INTO audit (event)\n   VALUES ($1)", ["signup"]);
      await c.query({ text: "UPDATE stats SET signups = signups + $1", values: [1n] } as any);
    });

  printed.length = 0;
  const text = await tx.build();

  const lines = [
    "BEGIN",
    `INSERT INTO users (email) VALUES ($1) RETURNING * -- params: ["john@doe.com"]`,
    "SAVEPOINT lakes_savepoint_1",
    `INSERT INTO audit (event) VALUES ($1) -- params: ["signup"]`,
    `UPDATE stats SET signups = signups + $1 -- params: ["1"]`,
    "COMMIT",
  ];
  expect(printed).toEqual(lines);
  expect(text).toBe(lines.join("\n"));
  expect(state.statements).toEqual([]);           // nothing was sent

  // the queue is kept: commit() sends the same statements
  await tx.commit();
  expect(state.statements).toEqual([
    "BEGIN",
    "INSERT INTO users (email) VALUES ($1) RETURNING *",
    "SAVEPOINT lakes_savepoint_1",
    "INSERT INTO audit (event)\n   VALUES ($1)",
    "UPDATE stats SET signups = signups + $1",
    "COMMIT",
  ]);
});

test("build() shows the SQL of query builders sent with c.query()", async () => {
  const { pool } = fakePool();
  const tx = new Tx(pool);
  await tx.begin();
  tx.addOperation(async (c) => {
    const q = DB.table<{ id?: number; email: string }>("users").createQuery().values({ email: "a@b.c" }).build();
    await c.query(q.sql, q.params);
  });

  expect(await tx.build()).toBe([
    "BEGIN",
    `INSERT INTO users (email) VALUES ($1) RETURNING * -- params: ["a@b.c"]`,
    "COMMIT",
  ].join("\n"));
});

test("build() names the operation that threw without a database", async () => {
  const { pool } = fakePool();
  const tx = new Tx(pool);
  await tx.begin();
  tx.addOperation(async () => {}).savePoint().addOperation(async (c) => {
    const { rows } = await c.query("INSERT INTO users DEFAULT VALUES RETURNING id");
    if (!rows[0]) throw new Error("no row");
  });

  await expect(tx.build()).rejects.toThrow("tx.build(): operation 2 threw without a database: no row");
});

// --- inside tx.addOperation(), only c.query() reaches the transaction ---------------------------

interface Row { readonly id?: number; email: string }

test("a model query, execute(), DB.rawQuery() or DB.transaction() inside an operation throws and rolls back", async () => {
  const users = DB.table<Row>("users");
  const refused: Array<() => Promise<unknown>> = [
    () => users.create({ email: "a@b.c" }),
    () => users.where("id", 1).get(),
    () => users.createQuery().values({ email: "a@b.c" }).execute(),
    () => DB.rawQuery("SELECT 1"),
    () => DB.transaction(async () => {}),
    () => DB.beginTransaction(),
  ];

  for (const call of refused) {
    const { state, pool } = fakePool();
    const tx = new Tx(pool);
    await tx.begin();
    tx.addOperation(async () => { await call(); });

    await expect(tx.commit()).rejects.toThrow("inside tx.addOperation() only c.query() runs in the transaction");
    expect(state.statements).toEqual(["BEGIN", "ROLLBACK"]);
    expect(state.releases).toBe(1);
  }
});

test("built queries and hand-written SQL sent with c.query() are allowed", async () => {
  const { state, pool } = fakePool();
  const tx = new Tx(pool);
  await tx.begin();
  tx.addOperation(async (c) => {
    const q = DB.table<Row>("users").createQuery().values({ email: "a@b.c" }).build();
    await c.query(q.sql, q.params);
    await c.query("INSERT INTO audit (event) VALUES ($1)", ["signup"]);
  });

  await tx.commit();
  expect(state.statements).toEqual([
    "BEGIN",
    "INSERT INTO users (email) VALUES ($1) RETURNING *",
    "INSERT INTO audit (event) VALUES ($1)",
    "COMMIT",
  ]);
});

test("build() refuses the same calls and names the operation", async () => {
  const { pool } = fakePool();
  const tx = new Tx(pool);
  await tx.begin();
  tx.addOperation(async (c) => { await c.query("SELECT 1"); })
    .addOperation(async () => { await DB.table<Row>("users").create({ email: "a@b.c" }); });

  await expect(tx.build()).rejects.toThrow("tx.build(): operation 2 threw without a database: LakesORM: inside tx.addOperation() only c.query()");
});

test("queries outside the operations are not affected", async () => {
  const { pool } = fakePool();
  const tx = new Tx(pool);
  await tx.begin();
  tx.addOperation(async (c) => { await c.query("SELECT 1"); });
  await tx.commit();

  // after commit(), and outside any operation, the connection lookup is not refused (it gives the pool again)
  const pools = connections as unknown as Map<string | undefined, unknown>;
  const key = process.env.DATABASE_URL;
  const saved = pools.get(key);
  pools.set(key, pool);
  try {
    expect((new Tx(pool) as any).connection.queryConnection()).toBe(pools.get(key));
  } finally {
    if (saved) pools.set(key, saved); else pools.delete(key);
  }
});
