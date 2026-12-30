import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DB } from "../src/database/lakes/models/table";
import { LakesPool } from "../src/database/lakes/pools/lakes-pool";
import { SqliteDialect } from "../src/database/lakes/dialects/sqlite-dialect";
import { dialectFor } from "../src/database/lakes/dialects/dialects";
import { MigrationCtl } from "../src/database/lakes/ctl/migration";
import { AlterTableBuilder, CreateTableBuilder, DeleteTableBuilder } from "../src/database/lakes/builder/query-schema";
import { UpsertQueryBuilder } from "../src/database/lakes/builder/query-mutations";
import { column } from "../src/database/lakes/abstracts/builder-core";
import { LakesError } from "../src/database/lakes/tools/lakes-error";

// the SQL of the SQLite dialect, run on real SQLite databases (files in a temporary folder): no server needed
interface User { readonly id?: number; email: string; role: string; settings?: unknown; createdAt?: string; updatedAt?: string }

const folder = mkdtempSync(path.join(tmpdir(), "lakesorm-sqlite-dialect-"));
let file = 0;
const savedWaitTime = process.env.CONNECTION_WAIT_TIME;

const sql = (text: string) => text.replace(/\s+/g, " ").trim();
const users = () => DB.table<User>("users", { timestamps: true });

// the users table as a generated migration makes it: SERIAL id, created_at / updated_at set by the database
async function createUsers(): Promise<void> {
  await new CreateTableBuilder<User>("users")
    .addColumn("id", "SERIAL", { primaryKey: true })
    .addColumn("email", "VARCHAR(255)", { unique: true })
    .addColumn("role", "VARCHAR(50)", { default: "'user'" })
    .addColumn("settings", "JSONB", { nullable: true })
    .addColumn("createdAt", "TIMESTAMP WITH TIME ZONE", { defaultFn: "NOW()" })
    .addColumn("updatedAt", "TIMESTAMP WITH TIME ZONE", { defaultFn: "NOW()" })
    .execute();
}

beforeAll(() => {
  delete process.env.CONNECTION_WAIT_TIME;
  // the fake pools other test files left (DB.disconnect() would try to end them)
  (LakesPool as unknown as { pools: Map<unknown, unknown> }).pools.clear();
});
beforeEach(() => {
  LakesPool.forgetWrites();
  LakesPool.useDatabaseConfig({ driver: "sqlite", writes: [{ file: path.join(folder, `test-${++file}.db`) }] });
});
afterEach(async () => {
  await DB.disconnect();
  LakesPool.resetDatabaseConfig();
});
afterAll(() => {
  if (savedWaitTime !== undefined) process.env.CONNECTION_WAIT_TIME = savedWaitTime;
});

// ---- the dialect ----

test("sqlite has the SQLite dialect", () => {
  expect(dialectFor("sqlite")).toBeInstanceOf(SqliteDialect);
  expect(DB.table("users").selectQuery()["connection"].dialect.driver).toBe("sqlite");
});

test("SqliteDialect writes SQLite's SQL", () => {
  const sqlite = new SqliteDialect();
  expect(sqlite.now()).toBe("strftime('%Y-%m-%dT%H:%M:%fZ', 'now')");
  expect(sqlite.columnType("SERIAL")).toBe("INTEGER");
  expect(sqlite.columnType("BIGSERIAL")).toBe("INTEGER");
  expect(sqlite.columnType("BYTEA")).toBe("BLOB");
  expect(sqlite.columnType("TIMESTAMP WITH TIME ZONE")).toBe("TIMESTAMP WITH TIME ZONE");
  expect(sqlite.columnType("VARCHAR(255)")).toBe("VARCHAR(255)");
  expect(sqlite.columnDefault("NOW()")).toBe("(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))");
  expect(sqlite.columnDefault("CURRENT_DATE")).toBe("CURRENT_DATE");
  expect(sqlite.columnDefault(5)).toBe("5");
  expect(sqlite.autoIncrementKey()).toBe("INTEGER PRIMARY KEY AUTOINCREMENT");
  expect(sqlite.dropTable("users")).toBe("DROP TABLE IF EXISTS users");
  expect(sqlite.alterTable("users", ['ADD COLUMN "a" TEXT'], ['DROP COLUMN "b"'])).toBe('ALTER TABLE users ADD COLUMN "a" TEXT;\nALTER TABLE users DROP COLUMN "b";');
  expect(sqlite.operator("ILIKE")).toBe("LIKE");
  expect(sqlite.operator(">=")).toBe(">=");
  expect(sqlite.returningAll("users")).toBe("*");
  expect(sqlite.jsonText("settings", ["?1", "?2"])).toBe("CAST(settings -> ?1 ->> ?2 AS TEXT)");
  expect(sqlite.olderThan("locked_at", 10)).toBe("locked_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-10 minutes')");
});

test("what SQLite doesn't have is a LakesError that says what to do instead", () => {
  const sqlite = new SqliteDialect();
  expect(() => sqlite.columnType("INTERVAL")).toThrow("SQLite has no INTERVAL type");
  expect(() => sqlite.columnDefault("uuidv7()")).toThrow("give them from the application (uuidv7() of lakesorm)");
  expect(() => sqlite.alterTable("users", ['ADD PRIMARY KEY ("a")'], [])).toThrow("SQLite can't add a primary key");
  expect(() => sqlite.operator("@>")).toThrow("SQLite has no JSON containment");
  expect(() => users().selectQuery().whereJsonContains("settings", { a: 1 })).toThrow(LakesError);
});

// ---- the ORM on SQLite ----

test("a table made as a generated migration makes it: numbered ids, dates written by the database in ISO 8601", async () => {
  await createUsers();
  const created = await users().create({ email: "a@b.c", role: "user" });
  const second = await users().create({ email: "d@e.f", role: "user" });

  expect(created.id).toBe(1);
  expect(second.id).toBe(2);
  // written by the database as ISO 8601 UTC, read back as a Date
  expect(created.createdAt as unknown).toBeInstanceOf(Date);
  expect(Math.abs(Date.now() - (created.createdAt as unknown as Date).getTime())).toBeLessThan(60_000);
});

test("count(), update() through a builder, and ILIKE run on SQLite", async () => {
  await createUsers();
  await users().insert([{ email: "Ann@b.c", role: "user" }, { email: "bob@b.c", role: "user" }, { email: "cy@b.c", role: "vip" }]);

  expect(await users().selectQuery().where("role", "user").count()).toBe(2);
  expect(await users().selectQuery().count()).toBe(3);

  const updated = await users().where("email", "bob@b.c").update({ role: "admin" });
  expect(updated).toHaveLength(1);
  expect(updated[0]).toMatchObject({ email: "bob@b.c", role: "admin" });
  expect(updated[0]!.updatedAt as unknown).toBeInstanceOf(Date);

  // SQLite's LIKE ignores case, as ILIKE does
  const found = await users().selectQuery().where("email", "ILIKE", "ann%").get();
  expect(found.map((user) => user.email)).toEqual(["Ann@b.c"]);
});

test("whereJsonEquals() reads a JSON path as text, so a number and its text both match", async () => {
  await createUsers();
  await users().create({ email: "a@b.c", role: "user", settings: { theme: { color: "dark" }, level: 2 } });
  await users().create({ email: "d@e.f", role: "user", settings: { theme: { color: "light" }, level: 3 } });

  expect((await users().selectQuery().whereJsonEquals("settings", ["theme", "color"], "dark").get()).map((u) => u.email)).toEqual(["a@b.c"]);
  expect((await users().selectQuery().whereJsonEquals("settings", ["level"], 3).get()).map((u) => u.email)).toEqual(["d@e.f"]);
  expect((await users().selectQuery().whereJsonEquals("settings", ["level"], "3").get()).map((u) => u.email)).toEqual(["d@e.f"]);
});

test("an upsert updates the row it conflicts with", async () => {
  await createUsers();
  await users().create({ email: "a@b.c", role: "user" });

  const rows = await new UpsertQueryBuilder<User>("users", []).values([{ email: "a@b.c", role: "vip" }]).conflictOn("email").doUpdateSet("role").execute();
  expect(rows).toHaveLength(1);
  expect(await DB.rawQuery("SELECT email, role FROM users")).toEqual([{ email: "a@b.c", role: "vip" }]);
});

test("update() through a join is an UPDATE ... FROM that writes only the queried table", async () => {
  await DB.rawQuery("CREATE TABLE teams (id INTEGER PRIMARY KEY, name TEXT)");
  await DB.rawQuery("CREATE TABLE players (id INTEGER PRIMARY KEY, team_id INTEGER, score INTEGER)");
  await DB.rawQuery("INSERT INTO teams (id, name) VALUES (1, 'red'), (2, 'blue')");
  await DB.rawQuery("INSERT INTO players (team_id, score) VALUES (1, 0), (2, 0)");

  interface Team { readonly id?: number; name: string }
  interface Player { readonly id?: number; teamId: number; score: number }
  const players = DB.table<Player>("players");
  const rows = await players.join(DB.table<Team>("teams"), "teamId", "id").where("teams.name", "red").update({ score: column("teams.id") as never });

  expect(rows).toEqual([{ id: 1, teamId: 1, score: 1 }]);
  expect(await DB.rawQuery("SELECT team_id, score FROM players ORDER BY id")).toEqual([{ teamId: 1, score: 1 }, { teamId: 2, score: 0 }]);
});

test("alterTable() sends one ALTER TABLE per column, and dropTable() drops the table", async () => {
  await createUsers();

  await new AlterTableBuilder<any>("users").addColumn("nickname", "TEXT", { nullable: true }).addColumn("age", "INT", { default: 0 }).dropColumn("settings").execute();
  const columns = (await DB.rawQuery<{ name: string }>("SELECT name FROM pragma_table_info('users')")).map((c) => c.name);
  expect(columns).toEqual(["id", "email", "role", "created_at", "updated_at", "nickname", "age"]);

  expect(sql(new AlterTableBuilder<any>("users").dropColumn("age").build().sql)).toBe('ALTER TABLE users DROP COLUMN "age";');

  await new DeleteTableBuilder("users").execute();
  expect(await DB.rawQuery("SELECT name FROM sqlite_schema WHERE name = 'users'")).toEqual([]);
});

test("alterTable() refuses what SQLite can't add, saying what to do instead; a constant default with NOT NULL is added", async () => {
  await createUsers();
  const alter = () => new AlterTableBuilder<any>("users");

  expect(() => alter().addColumn("seenAt", "TIMESTAMP WITH TIME ZONE", { defaultFn: "NOW()" }).build())
    .toThrow("SQLite can't add the column seen_at to the table users with a default that is an expression");
  expect(() => alter().addColumn("code", "TEXT", { unique: true }).build())
    .toThrow("SQLite can't add the column code to the table users as UNIQUE: add it without unique, then a unique index");
  expect(() => alter().addColumn("ref", "INTEGER", { primaryKey: true }).build())
    .toThrow("SQLite can't add the column ref to the table users as a primary key");
  expect(() => alter().addColumn("level", "INTEGER", { nullable: false }).build())
    .toThrow("SQLite can't add the column level to the table users as NOT NULL without a default");
  expect(() => alter().addColumn("seenAt", "TIMESTAMP", { defaultFn: "NOW()" }).build()).toThrow(LakesError);

  // what SQLite takes: NOT NULL with a constant default, a nullable column, a text default that says UNIQUE
  await alter().addColumn("level", "INTEGER", { nullable: false, default: 1 }).addColumn("note", "TEXT", { default: "'UNIQUE NOT NULL'" }).execute();
  await DB.rawQuery("INSERT INTO users (email) VALUES ('a@b.c')");
  expect(await DB.rawQuery("SELECT level, note FROM users")).toEqual([{ level: 1, note: "UNIQUE NOT NULL" }]);
});

test("the migration runner keeps its tables and its lock on SQLite", async () => {
  const runner = new MigrationCtl() as any;
  await runner.initialize();
  // twice: the tables and the lock row are made once
  await runner.initialize();

  expect(await runner.acquireLock()).toBe(true);
  // the lock is held: a second run can't take it
  const other = new MigrationCtl() as any;
  expect(await other.acquireLock()).toBe(false);
  await runner.releaseLock();
  expect(await other.acquireLock()).toBe(true);
  await other.releaseLock();

  // a lock left by a crashed run expires after 10 minutes
  await DB.rawQuery("UPDATE schema_migrations_lock SET locked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-11 minutes'), locked_by = 'crashed'");
  expect(await runner.acquireLock()).toBe(true);
  await runner.releaseLock();
});
