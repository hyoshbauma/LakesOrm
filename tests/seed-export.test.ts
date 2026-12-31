import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DB } from "../src/database/lakes/models/table";
import { LakesPool } from "../src/database/lakes/pools/lakes-pool";
import { SeedCtl } from "../src/database/lakes/ctl/seed";
import { SeedExportCtl } from "../src/database/lakes/ctl/seed-export";
import { SeedTemplate } from "../src/database/lakes/templates/seed.template";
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

test("the file: DB.table() and syncIds() for numeric ids, every value as TypeScript", () => {
  const content = SeedTemplate.dataContent("users-data", "20261231101500", "users", [
    { id: 1, email: "a\"b", born: new Date("2026-01-02T03:04:05.000Z"), photo: Buffer.from("hi"), meta: { a: [1] }, big: 9007199254740993n, "odd-name": null },
  ]);

  expect(content).toContain('import { AbstractSeed, DB } from "lakesorm";');
  expect(content).toContain("protected name = 'users-data';");
  expect(content).toContain("protected timestamp = 20261231101500;");
  expect(content).toContain("public production = false;");
  expect(content).toContain("await this.insertInChunks(DB.table('users'), rows);");
  expect(content).toContain("await this.syncIds('users');");
  expect(content).toContain('{ id: 1, email: "a\\"b", born: new Date("2026-01-02T03:04:05.000Z"), photo: Buffer.from("aGk=", "base64"), meta: {"a":[1]}, big: 9007199254740993n, "odd-name": null },');
  // uuid ids: no sequence to move
  expect(SeedTemplate.dataContent("t-data", "1", "t", [{ id: "0190-uuid" }])).not.toContain("syncIds");
  expect(SeedTemplate.dataSeedName("order_items")).toBe("order-items-data");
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
