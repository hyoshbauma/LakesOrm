import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DB } from "../src/database/lakes/models/table";
import { LakesPool } from "../src/database/lakes/pools/lakes-pool";
import { SeedCtl } from "../src/database/lakes/ctl/seed";
import { SeedExportCtl } from "../src/database/lakes/ctl/seed-export";
import { SeedTemplate } from "../src/database/lakes/templates/seed.template";
import type { SeedDataPlan } from "../src/database/lakes/interfaces/seed";
import { LakesCtlService } from "../src/database/lakes/ctl/lakes-ctl.service";
import { PgDialect } from "../src/database/lakes/dialects/pg-dialect";
import { lakesLogger, setLakesLogger } from "../src/database/lakes/tools/lakes-logger";

// lakes seed -e on real SQLite databases (files in a temporary folder): no server needed
const folder = mkdtempSync(path.join(tmpdir(), "lakesorm-seed-export-"));
const index = path.resolve(import.meta.dir, "../index.ts");
let count = 0;
const lines: string[] = [];
const savedWaitTime = process.env.CONNECTION_WAIT_TIME;
const savedLogger = lakesLogger();

// a new database file with users and posts (posts.user_id -> users.id) and an empty tags table
async function useDatabase(): Promise<void> {
  LakesPool.useDatabaseConfig({ driver: "sqlite", writes: [{ file: path.join(folder, `db-${++count}.db`) }] });
  await DB.rawQuery(`CREATE TABLE posts (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users (id), title TEXT, meta JSONB, published BOOLEAN, created_at TIMESTAMP)`);
  await DB.rawQuery(`CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL, secret TEXT, active BOOLEAN, born DATE)`);
  await DB.rawQuery(`CREATE TABLE tags (id INTEGER PRIMARY KEY, name TEXT)`);
}

async function fill(): Promise<void> {
  await DB.table("users").insert([
    { id: 1, email: "ann@example.com", secret: "v1:iv:ciphertext==", active: true, born: new Date(1990, 4, 17) },
    { id: 2, email: "bob@example.com", secret: null, active: false, born: null },
  ]);
  await DB.table("posts").insert([
    { id: 10, userId: 1, title: "It's \"quoted\"\nand two lines", meta: { tags: ["a", "b"], n: 1 }, published: true, createdAt: new Date("2026-12-30T08:15:00.000Z") },
    { id: 11, userId: 2, title: null, meta: null, published: false, createdAt: new Date("2026-12-31T23:59:59.500Z") },
  ]);
}

// an export into a seed folder of its own; the files import "lakesorm" from this repo's index.ts
function exporter(): { svc: SeedExportCtl; dir: string } {
  const dir = path.join(folder, `seeds-${++count}`);
  mkdirSync(dir, { recursive: true });
  const template = new SeedTemplate();
  (template as unknown as { seedsPath: string }).seedsPath = dir;
  return { svc: new SeedExportCtl(template), dir };
}

function files(dir: string): string[] {
  return readdirSync(dir).filter((file) => file.endsWith(".ts")).sort();
}

// the seeds of a folder run by the seed runner (their "lakesorm" import pointed at index.ts)
function runner(dir: string): SeedCtl {
  for (const file of files(dir)) {
    const source = readFileSync(path.join(dir, file), "utf8").replace('from "lakesorm"', `from ${JSON.stringify(index)}`);
    writeFileSync(path.join(dir, file), source);
  }
  const svc = new SeedCtl();
  (svc as unknown as { seedsPath: string }).seedsPath = dir;
  (svc as unknown as { migrations: { migrationsPath: string } }).migrations.migrationsPath = path.join(dir, "no-migrations");
  return svc;
}

beforeAll(() => {
  delete process.env.CONNECTION_WAIT_TIME;
  (LakesPool as unknown as { pools: Map<unknown, unknown> }).pools.clear();
  setLakesLogger({ info: (message) => lines.push(message), warn: (message) => lines.push(message), error: () => {} });
});
beforeEach(async () => {
  lines.length = 0;
  LakesPool.forgetWrites();
  await useDatabase();
});
afterEach(async () => {
  await DB.disconnect();
  LakesPool.resetDatabaseConfig();
});
afterAll(() => {
  setLakesLogger(savedLogger);
  if (savedWaitTime !== undefined) process.env.CONNECTION_WAIT_TIME = savedWaitTime;
  rmSync(folder, { recursive: true, force: true });
});

test("one seed per table with rows, a table after those it references; empty and LakesORM's tables left out", async () => {
  await fill();
  // LakesORM's own table: never exported
  await DB.rawQuery(`CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT)`);
  await DB.rawQuery(`INSERT INTO schema_migrations (name) VALUES ('x')`);
  const { svc, dir } = exporter();

  const results = await svc.run();

  expect(results.map((r) => [r.table, r.seed, r.rows])).toEqual([
    ["tags", undefined, 0], ["users", "users-data", 2], ["posts", "posts-data", 2],
  ]);
  const written = files(dir);
  expect(written.map((file) => file.replace(/^[\d_]+_/, ""))).toEqual(["users-data.ts", "posts-data.ts"]);
  // the times give the order the seeds run in
  expect(written[0]! < written[1]!).toBe(true);
});

test("the seeds put the same rows back in another database, as they were stored", async () => {
  await fill();
  const before = {
    users: await DB.rawQuery("SELECT * FROM users ORDER BY id"),
    posts: await DB.rawQuery("SELECT * FROM posts ORDER BY id"),
  };
  const { svc, dir } = exporter();
  await svc.run();
  await DB.disconnect();

  await useDatabase();
  const results = await runner(dir).run();

  expect(results.map((r) => [r.name, r.status])).toEqual([["users-data", "success"], ["posts-data", "success"]]);
  expect(await DB.rawQuery("SELECT * FROM users ORDER BY id")).toEqual(before.users);
  expect(await DB.rawQuery("SELECT * FROM posts ORDER BY id")).toEqual(before.posts);
  // the encrypted value is copied as it is stored, never decrypted
  expect(readFileSync(path.join(dir, files(dir)[0]!), "utf8")).toContain('secret: "v1:iv:ciphertext=="');
  // the next row gets a new id
  await DB.table("users").insert([{ email: "new@example.com" }]);
  expect((await DB.rawQuery<{ id: number }>("SELECT MAX(id) AS id FROM users"))[0]!.id).toBe(3);
});

test("only the tables named (SQL names or keys), in their run order, and at most --limit rows each", async () => {
  await fill();
  const { svc, dir } = exporter();

  const results = await svc.run({ tables: ["post", "users"], limit: 1 });

  expect(results.map((r) => [r.table, r.rows])).toEqual([["users", 1], ["posts", 1]]);
  expect(files(dir)).toHaveLength(2);
  expect(readFileSync(path.join(dir, files(dir)[0]!), "utf8")).toContain('email: "ann@example.com"');
  expect(readFileSync(path.join(dir, files(dir)[0]!), "utf8")).not.toContain("bob@example.com");
});

test("an unknown table, a bad --limit, or a seed already there: a LakesError, and no file written", async () => {
  await fill();
  const { svc, dir } = exporter();

  await expect(svc.run({ tables: ["nope"] })).rejects.toThrow("no table named nope in the database (tables: posts, tags, users)");
  await DB.rawQuery(`CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT)`);
  await expect(svc.run({ tables: ["schema_migrations"] })).rejects.toThrow("no table named schema_migrations");
  await expect(svc.run({ limit: 0 })).rejects.toThrow("seed -e --limit takes a whole number of 1 or more (it is 0)");

  await svc.run({ tables: ["users"] });
  await expect(svc.run()).rejects.toThrow(/_users-data\.ts already there: delete it first \(bun lakes seed -d users-data\), or export the other tables only/);
  expect(files(dir).map((file) => file.replace(/^[\d_]+_/, ""))).toEqual(["users-data.ts"]);
});

test("the file: the rows inside run(), DB.table(), syncIds() for an integer key, every value as TypeScript", () => {
  const plan: SeedDataPlan = {
    table: "users",
    columns: [
      { name: "id", kind: "integer" }, { name: "email", kind: "other" }, { name: "born", kind: "date" }, { name: "seen", kind: "other" },
      { name: "photo", kind: "other" }, { name: "meta", kind: "json" }, { name: "tags", kind: "json" }, { name: "big", kind: "integer" }, { name: "odd-name", kind: "other" },
    ],
    rows: [{ id: 1, email: "a\"b", born: new Date(1990, 4, 17), seen: new Date("2026-01-02T03:04:05.000Z"), photo: Buffer.from("hi"), meta: { a: [1] }, tags: ["x", "y"], big: 9007199254740993n, "odd-name": null }],
    deferred: [], links: [], syncKey: "id", leftOut: ["full_name (generated: the database computes it)"],
  };
  const content = SeedTemplate.dataContent("users-data", "20261231101500", plan);

  expect(content).toContain('import { AbstractSeed, DB } from "lakesorm";');
  expect(content).toContain("protected override name = 'users-data';");
  expect(content).toContain("protected override timestamp = 20261231101500;");
  expect(content).toContain("public override production = false;");
  expect(content).toContain("// Left out: full_name (generated: the database computes it).");
  // the rows are inside run(): editing them changes the seed's checksum
  expect(content).toMatch(/public async run\(\): Promise<void> \{\s+const rows: Record<string, unknown>\[\] = \[/);
  expect(content).toContain("await this.insertInChunks(DB.table('users'), rows);");
  expect(content).toContain("await this.syncIds('users');");
  // a DATE as its day (the same in any time zone), JSON as JSON text, a big integer as a bigint
  expect(content).toContain('{ id: 1, email: "a\\"b", born: "1990-05-17", seen: new Date("2026-01-02T03:04:05.000Z"), photo: Buffer.from("aGk=", "base64"), '
    + 'meta: JSON.stringify({"a":[1]}), tags: JSON.stringify(["x","y"]), big: 9007199254740993n, "odd-name": null },');
  // no integer key: no sequence to move
  expect(SeedTemplate.dataContent("t-data", "1", { ...plan, table: "t", syncKey: undefined })).not.toContain("syncIds");
  expect(SeedTemplate.dataContent("t-data", "1", { ...plan, table: "t", syncKey: "code" })).toContain("await this.syncIds('t', 'code');");
  expect(SeedTemplate.dataSeedName("order_items")).toBe("order-items-data");
});

test("a DATE comes back as its day after the seed runs in another time zone", () => {
  // what the drivers read: local midnight of the day, in whatever zone the export runs
  for (const date of [new Date(1990, 4, 17), new Date(1990, 4, 17, 0, 0, 0)]) {
    expect(SeedTemplate.literal(date, "date")).toBe('"1990-05-17"');
  }
});

test("generated columns and names that aren't snake_case are left out; a text id gets no syncIds()", async () => {
  await DB.rawQuery(`CREATE TABLE people (code TEXT PRIMARY KEY, first TEXT, last TEXT, "createdAt" TEXT, full_name TEXT GENERATED ALWAYS AS (first || ' ' || last) VIRTUAL)`);
  await DB.rawQuery(`INSERT INTO people (code, first, last, "createdAt") VALUES ('1001', 'Ann', 'Lee', 'x')`);
  const { svc, dir } = exporter();

  await svc.run({ tables: ["people"] });

  const content = readFileSync(path.join(dir, files(dir)[0]!), "utf8");
  expect(content).toContain('{ code: "1001", first: "Ann", last: "Lee" },');
  expect(content).toContain("// Left out: createdAt (not snake_case), full_name (generated: the database computes it).");
  expect(content).not.toContain("syncIds");
  expect(lines).toContain("LakesORM: people.createdAt left out: its name isn't snake_case (letters, digits and _)");

  await DB.disconnect();
  await useDatabase();
  await DB.rawQuery(`CREATE TABLE people (code TEXT PRIMARY KEY, first TEXT, last TEXT, "createdAt" TEXT, full_name TEXT GENERATED ALWAYS AS (first || ' ' || last) VIRTUAL)`);
  await runner(dir).run();
  expect(await DB.rawQuery("SELECT full_name FROM people")).toEqual([{ fullName: "Ann Lee" }]);
});

test("--limit brings in the rows the kept rows point at, so the seeds' foreign keys still match", async () => {
  await DB.table("users").insert([{ id: 1, email: "a@x" }, { id: 2, email: "b@x" }, { id: 3, email: "c@x" }]);
  await DB.table("posts").insert([{ id: 10, userId: 3, title: "first" }, { id: 11, userId: 1, title: "second" }]);
  const { svc, dir } = exporter();

  const results = await svc.run({ tables: ["users", "posts"], limit: 1 });

  // users: its first row, and user 3 that post 10 points at
  expect(results.map((r) => [r.table, r.rows])).toEqual([["users", 2], ["posts", 1]]);
  await DB.disconnect();
  await useDatabase();
  expect((await runner(dir).run()).map((r) => r.status)).toEqual(["success", "success"]);
  expect(await DB.rawQuery("SELECT id FROM users ORDER BY id")).toEqual([{ id: 1 }, { id: 3 }]);
});

test("a foreign key to its own table, or a cycle between tables, is set after the rows it points at are in", async () => {
  await DB.rawQuery(`CREATE TABLE categories (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES categories (id), name TEXT)`);
  // a parent that comes after its child
  await DB.rawQuery(`INSERT INTO categories (id, parent_id, name) VALUES (5, NULL, 'root')`);
  await DB.rawQuery(`INSERT INTO categories (id, parent_id, name) VALUES (1, 5, 'child')`);
  await DB.rawQuery(`CREATE TABLE a (id INTEGER PRIMARY KEY, b_id INTEGER REFERENCES b (id))`);
  await DB.rawQuery(`CREATE TABLE b (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a (id))`);
  await DB.rawQuery(`INSERT INTO a (id) VALUES (1)`);
  await DB.rawQuery(`INSERT INTO b (id, a_id) VALUES (7, 1)`);
  await DB.rawQuery(`UPDATE a SET b_id = 7 WHERE id = 1`);
  const before = [await DB.rawQuery("SELECT * FROM categories ORDER BY id"), await DB.rawQuery("SELECT * FROM a"), await DB.rawQuery("SELECT * FROM b")];
  const { svc, dir } = exporter();

  await svc.run({ tables: ["categories", "a", "b"] });

  const a = readFileSync(path.join(dir, files(dir).find((f) => f.endsWith("_a-data.ts"))!), "utf8");
  const b = readFileSync(path.join(dir, files(dir).find((f) => f.endsWith("_b-data.ts"))!), "utf8");
  // a runs first: its b_id is inserted as null and set by b's seed, once b's rows are in
  expect(a).toContain("{ id: 1, b_id: null },");
  expect(b).toContain("await DB.table('a').updateQuery().set({ b_id: value }).where('id', key).execute();");
  expect(readFileSync(path.join(dir, files(dir).find((f) => f.endsWith("_categories-data.ts"))!), "utf8")).toContain("const categoriesParentId: [unknown, unknown][] = [\n      [1, 5],");

  await DB.disconnect();
  await useDatabase();
  await DB.rawQuery(`CREATE TABLE categories (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES categories (id), name TEXT)`);
  await DB.rawQuery(`CREATE TABLE a (id INTEGER PRIMARY KEY, b_id INTEGER REFERENCES b (id))`);
  await DB.rawQuery(`CREATE TABLE b (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a (id))`);
  expect((await runner(dir).run()).every((r) => r.status === "success")).toBe(true);
  expect([await DB.rawQuery("SELECT * FROM categories ORDER BY id"), await DB.rawQuery("SELECT * FROM a"), await DB.rawQuery("SELECT * FROM b")]).toEqual(before);
});

test("JSON arrays and integers past 2^53 go back exactly", async () => {
  await DB.rawQuery(`CREATE TABLE events (id INTEGER PRIMARY KEY, tags JSONB, snowflake BIGINT)`);
  await DB.rawQuery(`INSERT INTO events (id, tags, snowflake) VALUES (1, '["a","b"]', 1234567890123456789)`);
  const { svc, dir } = exporter();

  await svc.run({ tables: ["events"] });

  const content = readFileSync(path.join(dir, files(dir)[0]!), "utf8");
  expect(content).toContain('{ id: 1, tags: JSON.stringify(["a","b"]), snowflake: 1234567890123456789n },');
  await DB.disconnect();
  await useDatabase();
  await DB.rawQuery(`CREATE TABLE events (id INTEGER PRIMARY KEY, tags JSONB, snowflake BIGINT)`);
  await runner(dir).run();
  expect(await DB.rawQuery("SELECT tags, CAST(snowflake AS TEXT) AS s FROM events")).toEqual([{ tags: ["a", "b"], s: "1234567890123456789" }]);
});

test("two tables that would get the same seed name: a LakesError, and no file written", async () => {
  await DB.rawQuery(`CREATE TABLE order_items (id INTEGER PRIMARY KEY)`);
  await DB.rawQuery(`CREATE TABLE order__items (id INTEGER PRIMARY KEY)`);
  await DB.rawQuery(`INSERT INTO order_items (id) VALUES (1)`);
  await DB.rawQuery(`INSERT INTO order__items (id) VALUES (1)`);
  const { svc, dir } = exporter();

  await expect(svc.run({ tables: ["order_items", "order__items"] })).rejects.toThrow("tables order__items, order_items would get the same seed name (order-items-data)");
  expect(files(dir)).toEqual([]);
});

test("PostgreSQL: the tables come from its catalog, and syncIds() moves the column's sequence", () => {
  const sql = (text: string) => text.replace(/\s+/g, " ").trim();
  const pg = new PgDialect();
  expect(sql(pg.tableReferences())).toContain("FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace LEFT JOIN pg_constraint con ON con.conrelid = c.oid AND con.contype = 'f'");
  expect(pg.syncIds("users", "id")).toBe("SELECT setval(pg_get_serial_sequence($1, $2), COALESCE(MAX(id), 0) + 1, false) FROM users");
});

test("lakes seed -e prints the seeds in their run order and the tables without rows", async () => {
  const exportCtl = { run: async () => [{ table: "tags", rows: 0 }, { table: "users", seed: "users-data", file: "f", rows: 2 }, { table: "posts", seed: "posts-data", file: "g", rows: 1 }] };
  const migrations = { close: async () => {} };
  const svc = new LakesCtlService(migrations as never, {} as never, undefined, undefined, undefined, undefined, undefined, undefined, undefined, exportCtl as never);

  await svc.seedExportTables();

  expect(lines).toEqual([
    "\n2 seeds written, run in this order by bun lakes seed -r:",
    "  users-data (2 rows)",
    "  posts-data (1 row)",
    "No rows, no seed: tags",
    "Encrypted columns stay encrypted in the files: running them needs the same APP_KEY.",
  ]);
});
