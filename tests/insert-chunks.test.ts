import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { InsertBuilder, chunkRows, MAX_INSERT_PARAMS } from "../src/database/lakes/builder/query-mutations";
import { CreateTableBuilder } from "../src/database/lakes/builder/query-schema";
import { LakesPool } from "../src/database/lakes/pools/lakes-pool";
import { DB } from "../src/database/lakes/models/table";

// insertQuery().insertInChunks(): many rows in several INSERTs, run in one transaction
interface Tag { readonly id?: number; name: string; color?: string }

const sql = (text: string) => text.replace(/\s+/g, " ").trim();
const tags = (count: number, from = 0) => Array.from({ length: count }, (_, i) => ({ name: `tag-${from + i}` }));

// an insert builder of `tags` whose driver records each statement and answers with its rows
function builder() {
  const seen: { text: string; params: unknown[] }[] = [];
  const b = new InsertBuilder<Tag>("tags", []);
  (b as any).lakesOrm = {
    driver: "pgsql",
    db: { query: async (text: string, params: unknown[]) => { seen.push({ text, params }); return { rows: [{ id: seen.length, name: "x" }], rowCount: 1 }; } },
  };
  return { b, seen };
}

// ---- the statements ----

test("insertInChunks(2) cuts 5 rows into 3 INSERTs, each with its own $1, $2...", () => {
  const { b } = builder();
  const chunks = b.values(tags(5)).insertInChunks(2).build();

  expect(chunks.map((q) => sql(q.sql))).toEqual([
    "INSERT INTO tags (name) VALUES ($1), ($2) RETURNING *",
    "INSERT INTO tags (name) VALUES ($1), ($2) RETURNING *",
    "INSERT INTO tags (name) VALUES ($1) RETURNING *",
  ]);
  expect(chunks.map((q) => q.params)).toEqual([["tag-0", "tag-1"], ["tag-2", "tag-3"], ["tag-4"]]);
});

test("500 rows per INSERT by default; without insertInChunks() every row is in one", () => {
  expect(builder().b.values(tags(1200)).insertInChunks().build().map((q) => q.params.length)).toEqual([500, 500, 200]);
  expect(builder().b.values(tags(1200)).build().params.length).toBe(1200);
});

test("wide rows get fewer rows per INSERT: at most 30,000 placeholders", () => {
  const wide = Array.from({ length: 700 }, (_, i) => Object.fromEntries(Array.from({ length: 100 }, (_c, c) => [`c${c}`, i])));

  expect(chunkRows(wide).map((chunk) => chunk.length)).toEqual([300, 300, 100]);
  expect(MAX_INSERT_PARAMS).toBe(30000);
  // a column only some rows have still counts: the INSERT lists it for every row (DEFAULT where it is missing)
  const mixed = [{ a: 1 }, { b: 2 }, { c: 3 }];
  expect(chunkRows(mixed, 2).map((chunk) => chunk.length)).toEqual([2, 1]);
});

test("build() gives { sql, params } without insertInChunks(), and the list of INSERTs with it, even a list of one", () => {
  const one = builder().b.values(tags(2)).build();
  expect(sql(one.sql)).toBe("INSERT INTO tags (name) VALUES ($1), ($2) RETURNING *");
  expect(one.params).toEqual(["tag-0", "tag-1"]);

  const fits = builder().b.values(tags(2)).insertInChunks(5).build();
  expect(fits.map((q) => sql(q.sql))).toEqual(["INSERT INTO tags (name) VALUES ($1), ($2) RETURNING *"]);
  expect(builder().b.values(tags(3)).insertInChunks(2).build()).toHaveLength(2);
});

test("build() is what execute() sends, chunks or not", async () => {
  const chunked = builder();
  const built = chunked.b.values(tags(3)).insertInChunks(2).build();
  await chunked.b.execute();
  const sent = chunked.seen.filter((q) => q.text.startsWith("INSERT"));
  expect(sent.map((q) => ({ sql: q.text, params: q.params }))).toEqual(built);

  const plain = builder();
  const query = plain.b.values(tags(2)).build();
  await plain.b.execute();
  expect(plain.seen.map((q) => ({ sql: q.text, params: q.params }))).toEqual([query]);
});

test("a size that isn't a whole number of 1 or more is refused at once", () => {
  expect(() => builder().b.insertInChunks(0)).toThrow("insertInChunks() takes a size that is a whole number of 1 or more (it is 0)");
  expect(() => builder().b.insertInChunks(2.5)).toThrow("(it is 2.5)");
  expect(() => builder().b.insertInChunks(-1)).toThrow("(it is -1)");
});

test("no row is refused, as without chunks", () => {
  expect(() => builder().b.values([]).insertInChunks().build()).toThrow("insertQuery() needs at least one row in values()");
});

test("rows that fit in one INSERT run as one statement, without a transaction", async () => {
  const { b, seen } = builder();

  expect(await b.values(tags(3)).insertInChunks(10).execute()).toEqual([{ id: 1, name: "x" }]);
  expect(seen.map((q) => sql(q.text))).toEqual(["INSERT INTO tags (name) VALUES ($1), ($2), ($3) RETURNING *"]);
});

// ---- on a real SQLite database ----

const folder = mkdtempSync(path.join(tmpdir(), "lakesorm-insert-chunks-"));
let file = 0;
const savedWaitTime = process.env.CONNECTION_WAIT_TIME;

beforeAll(() => {
  delete process.env.CONNECTION_WAIT_TIME;
  (LakesPool as unknown as { pools: Map<unknown, unknown> }).pools.clear();
});
beforeEach(async () => {
  LakesPool.forgetWrites();
  LakesPool.useDatabaseConfig({ driver: "sqlite", writes: [{ file: path.join(folder, `test-${++file}.db`) }] });
  await new CreateTableBuilder<Tag>("tags")
    .addColumn("id", "SERIAL", { primaryKey: true })
    .addColumn("name", "VARCHAR(50)", { unique: true })
    .addColumn("color", "VARCHAR(20)", { nullable: true })
    .execute();
});
afterEach(async () => {
  await DB.disconnect();
  LakesPool.resetDatabaseConfig();
});
afterAll(() => {
  if (savedWaitTime !== undefined) process.env.CONNECTION_WAIT_TIME = savedWaitTime;
  rmSync(folder, { recursive: true, force: true });
});

const count = async () => (await DB.rawQuery<{ n: number }>("SELECT COUNT(*) AS n FROM tags"))[0]!.n;

test("execute() inserts every chunk and returns every new row, camelCased", async () => {
  const rows = await DB.table<Tag>("tags").insertQuery().values(tags(1234)).insertInChunks(100).execute();

  expect(rows).toHaveLength(1234);
  expect(rows[0]).toEqual({ id: 1, name: "tag-0", color: null });
  expect(rows[1233]).toEqual({ id: 1234, name: "tag-1233", color: null });
  expect(await count()).toBe(1234);
});

test("a failure in a later chunk keeps none of the rows", async () => {
  // the last row repeats the first name: the third INSERT fails on the unique column
  const rows = [...tags(250), { name: "tag-0" }];

  await expect(DB.table<Tag>("tags").insertQuery().values(rows).insertInChunks(100).execute()).rejects.toThrow();
  expect(await count()).toBe(0);
});

test("inside DB.transaction() the chunks join it: its rollback removes them", async () => {
  await expect(DB.transaction(async () => {
    await DB.table<Tag>("tags").insertQuery().values(tags(300)).insertInChunks(100).execute();
    expect(await count()).toBe(300);
    throw new Error("undo");
  })).rejects.toThrow("undo");

  expect(await count()).toBe(0);

  await DB.transaction(async () => {
    await DB.table<Tag>("tags").insertQuery().values(tags(300)).insertInChunks(100).execute();
  });
  expect(await count()).toBe(300);
});

// ---- rows that set different columns ----

test("PostgreSQL: a row that leaves a column out gets DEFAULT in the same INSERT", () => {
  const query = builder().b.values([{ name: "a" }, { name: "b", color: "red" }]).build();
  expect(sql(query.sql)).toBe("INSERT INTO tags (name, color) VALUES ($1, DEFAULT), ($2, $3) RETURNING *");
});

test("SQLite (no DEFAULT in VALUES): rows that set different columns go in INSERTs of their own, in order, and keep the defaults", async () => {
  await DB.rawQuery(`CREATE TABLE labels (id INTEGER PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL DEFAULT 'grey')`);
  const rows = [{ name: "a" }, { name: "b", color: "red" }, { name: "c", color: "blue" }, { name: "d" }];

  const inserted = await DB.table("labels").insertQuery().values(rows).execute();

  expect(inserted.map((row) => [row.name, row.color])).toEqual([["a", "grey"], ["b", "red"], ["c", "blue"], ["d", "grey"]]);
  // with insertInChunks(), build() gives the INSERTs: one per run of rows with the same columns
  const built = DB.table("labels").insertQuery().values(rows).insertInChunks().build();
  expect(built.map((q) => sql(q.sql))).toEqual([
    "INSERT INTO labels (name) VALUES ($1) RETURNING *",
    "INSERT INTO labels (name, color) VALUES ($1, $2), ($3, $4) RETURNING *",
    "INSERT INTO labels (name) VALUES ($1) RETURNING *",
  ]);
  // build() without it gives one statement: it says what to do
  expect(() => DB.table("labels").insertQuery().values(rows).build()).toThrow("SQLite has no DEFAULT in VALUES, and these rows set different columns, so they take 3 INSERTs");
  expect(sql(DB.table("labels").insertQuery().values([{ name: "x" }, { name: "y" }]).build().sql)).toBe("INSERT INTO labels (name) VALUES ($1), ($2) RETURNING *");
});

test("SQLite: the INSERTs of rows with different columns share a transaction: a failure keeps none", async () => {
  await DB.rawQuery(`CREATE TABLE labels (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, color TEXT NOT NULL DEFAULT 'grey')`);

  await expect(DB.table("labels").insertQuery().values([{ name: "a" }, { name: "b", color: "red" }, { name: "a" }]).execute()).rejects.toThrow();
  expect(await DB.rawQuery("SELECT COUNT(*) AS n FROM labels")).toEqual([{ n: 0 }]);
});

test("SQLite: an upsert whose rows set different columns is refused with what to do", async () => {
  expect(() => DB.table<Tag>("tags").upsertQuery().values([{ name: "a" }, { name: "b", color: "red" }]).conflictOn("name").build())
    .toThrow("SQLite has no DEFAULT in VALUES: give every row of upsertQuery() the same columns (null where there is no value)");
});
