import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DB } from "../src/database/lakes/models/table";
import { LakesPool, transactions } from "../src/database/lakes/pools/lakes-pool";
import { SqlitePool, isSqliteFile, sqlitePath, sqliteStatements, sqliteValue } from "../src/database/lakes/pools/sqlite-pool";
import { PostgresPool } from "../src/database/lakes/pools/postgres-pool";
import { ConfigurationError, ConnectionError, QueryError } from "../src/database/lakes/tools/lakes-error";

// SQLite needs no server: these tests run on real databases, in memory and in files of a temporary folder
interface User { readonly id?: number; email: string; role: string }

const folder = mkdtempSync(path.join(tmpdir(), "lakesorm-sqlite-"));
let file = 0;
const savedWaitTime = process.env.CONNECTION_WAIT_TIME;

// a new database for each test: a file of its own, or one in memory
function useSqlite(database: { file: string }): void {
  LakesPool.useDatabaseConfig({ driver: "sqlite", writes: [database] });
}
const newFile = () => ({ file: path.join(folder, `test-${++file}.db`) });

async function createUsers(): Promise<void> {
  await DB.rawQuery("CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE, role TEXT NOT NULL)");
}
const users = () => DB.table<User>("users");
const emails = async () => (await DB.rawQuery<{ email: string }>("SELECT email FROM users ORDER BY id")).map((row) => row.email);

beforeAll(() => {
  delete process.env.CONNECTION_WAIT_TIME;
  // the fake pools other test files left (DB.disconnect() would try to end them)
  (LakesPool as unknown as { pools: Map<unknown, unknown> }).pools.clear();
});
beforeEach(() => LakesPool.forgetWrites());
afterEach(async () => {
  await DB.disconnect();
  LakesPool.resetDatabaseConfig();
  delete process.env.CONNECTION_WAIT_TIME;
});
afterAll(() => {
  if (savedWaitTime !== undefined) process.env.CONNECTION_WAIT_TIME = savedWaitTime;
});

// ---- the SQL sent to SQLite ----

test("$1, $2... become ?1, ?2..., except inside quotes and comments; statements are counted", () => {
  expect(sqliteStatements("SELECT * FROM users WHERE id = $1 AND role = $12")).toEqual({ sql: "SELECT * FROM users WHERE id = ?1 AND role = ?12", count: 1 });
  expect(sqliteStatements("SELECT '$1; x', \"a$2\" -- $3;\n FROM t /* $4; */ WHERE a = $5").sql)
    .toBe("SELECT '$1; x', \"a$2\" -- $3;\n FROM t /* $4; */ WHERE a = ?5");
  expect(sqliteStatements("SELECT 'it''s; $1' WHERE a = $1").sql).toBe("SELECT 'it''s; $1' WHERE a = ?1");
  expect(sqliteStatements('CREATE TABLE "a" (id INT); \n CREATE INDEX i ON "a" (id);').count).toBe(2);
  expect(sqliteStatements("SELECT 1;").count).toBe(1);
});

test("values are stored as SQLite keeps them: dates as ISO text, JSON as text, undefined as null", () => {
  expect(sqliteValue(new Date("2026-12-29T10:00:00.000Z"))).toBe("2026-12-29T10:00:00.000Z");
  expect(sqliteValue({ a: [1, 2] })).toBe('{"a":[1,2]}');
  expect(sqliteValue([1])).toBe("[1]");
  expect(sqliteValue(undefined)).toBeNull();
  expect(sqliteValue(true)).toBe(true);
  expect(sqliteValue(5)).toBe(5);
});

// ---- the connection string ----

test("a SQLite DATABASE_URL is the file's path, from the project's folder; :memory: stays in memory", () => {
  expect(SqlitePool.fileOf("./data/app.db")).toBe(path.resolve(process.cwd(), "data/app.db"));
  expect(SqlitePool.fileOf("database.db")).toBe(path.resolve(process.cwd(), "database.db"));
  expect(SqlitePool.fileOf("/var/data/app.db")).toBe("/var/data/app.db");
  expect(SqlitePool.fileOf(" :memory: ")).toBe(":memory:");
  expect(sqlitePath("C:\\data\\app.db")).toBe("C:\\data\\app.db");
  expect(isSqliteFile("./database.db")).toBe(true);
  expect(isSqliteFile("./data/app.sqlite3")).toBe(true);
  expect(isSqliteFile("postgres://u@h/db.db")).toBe(false);
  expect(isSqliteFile("/var/run/postgresql")).toBe(false);
  expect(() => PostgresPool.checkUrl("postgres://u@h/db")).not.toThrow();
});

test("a connection string that doesn't go with the driver is a ConfigurationError", () => {
  expect(() => SqlitePool.fileOf("postgres://u@h/db")).toThrow("DB_DRIVER is sqlite, so the database must be a file: set DATABASE_URL=./database.db");
  expect(() => SqlitePool.fileOf(" ")).toThrow(ConfigurationError);
  // the sqlite: prefix is not taken: the message gives the path to write
  expect(() => SqlitePool.fileOf("sqlite:./data/app.db")).toThrow("a SQLite DATABASE_URL is the file's path, without the sqlite: prefix: set DATABASE_URL=./data/app.db");
  expect(() => PostgresPool.checkUrl("./app.db")).toThrow("DATABASE_URL is a SQLite file but DB_DRIVER is 'pgsql': set DB_DRIVER=sqlite");
  expect(() => PostgresPool.checkUrl("sqlite:./app.db")).toThrow("but DB_DRIVER is 'pgsql'");
  expect(() => LakesPool.open("./app.db", "pgsql")).toThrow("but DB_DRIVER is 'pgsql'");
  expect(() => LakesPool.open("postgres://u@h/db", "sqlite")).toThrow("DB_DRIVER is sqlite, so the database must be a file");
});

test("{ file } in database-config.ts is the SQLite database; replicas, several writes and SSL are refused", async () => {
  expect(LakesPool.toUrl({ file: "./data/app.db" }, "writes", 0)).toBe("./data/app.db");
  expect(LakesPool.isUnset({ file: "" })).toBe(true);
  expect(() => LakesPool.toUrl({ file: " " }, "writes", 0)).toThrow("has no file");

  LakesPool.useDatabaseConfig({ driver: "sqlite", writes: [newFile()], replicas: [newFile()] });
  expect(() => LakesPool.replicaUrls()).toThrow("a SQLite database is one local file, which has none");

  LakesPool.useDatabaseConfig({ driver: "sqlite", writes: [newFile(), newFile()] });
  expect(() => LakesPool.writeUrl()).toThrow("a SQLite database is one file: keep one in writes");

  LakesPool.useDatabaseConfig({ driver: "sqlite", sslMode: "true", writes: [newFile()] });
  await expect(DB.rawQuery("SELECT 1")).rejects.toThrow("SSL_MODE and SSL_PATH are for a PostgreSQL server");
});

test("DB_DRIVER takes pgsql or sqlite; any other is refused at the first query", async () => {
  LakesPool.useDatabaseConfig({ driver: "mysql", writes: [newFile()] });
  await expect(DB.rawQuery("SELECT 1")).rejects.toThrow("DB_DRIVER 'mysql' is not supported yet; LakesORM runs on PostgreSQL or SQLite: set DB_DRIVER=pgsql or DB_DRIVER=sqlite");
});

// ---- queries ----

test("the ORM's queries run on a SQLite file: CREATE, INSERT ... RETURNING, SELECT, DELETE", async () => {
  useSqlite(newFile());
  await createUsers();

  const created = await users().create({ email: "a@b.c", role: "user" });
  expect(created).toMatchObject({ id: 1, email: "a@b.c", role: "user" });
  await users().insert([{ email: "d@e.f", role: "vip" }, { email: "g@h.i", role: "user" }]);

  expect(await users().selectQuery().where("role", "user").get()).toHaveLength(2);
  const vip = await users().selectQuery().where("role", "vip").first();
  expect(vip?.email).toBe("d@e.f");

  // update() writes RETURNING users.*, which SQLite refuses: the SQLite dialect (phase 3) writes its own
  await DB.rawQuery("UPDATE users SET role = $1 WHERE email = $2", ["admin", "a@b.c"]);
  expect((await users().selectQuery().where("id", 1).first())?.role).toBe("admin");

  await users().deleteQuery().where("role", "user").execute();
  expect(await emails()).toEqual(["a@b.c", "d@e.f"]);
});

test("a CREATE TABLE with its CREATE INDEX runs as several statements", async () => {
  useSqlite(newFile());
  await DB.rawQuery('CREATE TABLE "t" (id INTEGER); CREATE INDEX IF NOT EXISTS "t_id" ON "t" (id);');
  expect(await DB.rawQuery("SELECT name FROM sqlite_schema WHERE type = 'index' AND name = 't_id'")).toEqual([{ name: "t_id" }]);
  await expect(DB.rawQuery("SELECT 1; SELECT 2", [1])).rejects.toThrow("a query with parameters must be one statement");
});

test("foreign keys are enforced (SQLite leaves them off by default)", async () => {
  useSqlite(newFile());
  await DB.rawQuery("CREATE TABLE teams (id INTEGER PRIMARY KEY)");
  await DB.rawQuery("CREATE TABLE players (id INTEGER PRIMARY KEY, team_id INTEGER REFERENCES teams (id))");
  const failure = await DB.rawQuery("INSERT INTO players (team_id) VALUES ($1)", [42]).catch((error) => error);
  expect(failure).toBeInstanceOf(QueryError);
  expect(failure.message).toContain("the row points to a row that does not exist");
});

// ---- transactions ----

test("DB.transaction() commits on a connection of its own, and rolls back when the callback throws", async () => {
  useSqlite(newFile());
  await createUsers();

  await DB.transaction(async () => {
    await users().create({ email: "kept@b.c", role: "user" });
  });
  await expect(DB.transaction(async () => {
    await users().create({ email: "undone@b.c", role: "user" });
    throw new Error("stop");
  })).rejects.toThrow("stop");

  expect(await emails()).toEqual(["kept@b.c"]);
});

test("a nested DB.transaction() is a savepoint: its failure undoes only its own work", async () => {
  useSqlite(newFile());
  await createUsers();

  await DB.transaction(async () => {
    await users().create({ email: "outer@b.c", role: "user" });
    await DB.transaction(async () => {
      await users().create({ email: "inner@b.c", role: "user" });
      throw new Error("inner");
    }).catch(() => {});
  });

  expect(await emails()).toEqual(["outer@b.c"]);
});

test("a write made elsewhere while a transaction runs waits for it, and never joins it", async () => {
  useSqlite(newFile());
  await createUsers();

  let outside: Promise<unknown> | undefined;
  await expect(DB.transaction(async () => {
    await users().create({ email: "in-transaction@b.c", role: "user" });
    // another code path (another request): outside the transaction's context
    outside = transactions.exit(() => DB.rawQuery("INSERT INTO users (email, role) VALUES ($1, $2)", ["outside@b.c", "user"]));
    await new Promise((resolve) => setTimeout(resolve, 20));
    throw new Error("roll back");
  })).rejects.toThrow("roll back");
  await outside;

  // the rollback took only the transaction's row
  expect(await emails()).toEqual(["outside@b.c"]);
});

test("on a file, a read made elsewhere during a transaction runs at once and sees only committed rows", async () => {
  useSqlite(newFile());
  await createUsers();
  await users().create({ email: "committed@b.c", role: "user" });

  let seen: string[] = [];
  await DB.transaction(async () => {
    await users().create({ email: "pending@b.c", role: "user" });
    seen = await LakesPool.connection().sharedPool().query("SELECT email FROM users ORDER BY id")
      .then((result) => (result as { rows: { email: string }[] }).rows.map((row) => row.email));
  });

  expect(seen).toEqual(["committed@b.c"]);
  expect(await emails()).toEqual(["committed@b.c", "pending@b.c"]);
});

test("a write waits CONNECTION_WAIT_TIME at most for a transaction to end, then fails with a ConnectionError", async () => {
  process.env.CONNECTION_WAIT_TIME = "0.05";
  useSqlite(newFile());
  await createUsers();

  let failure: unknown;
  await DB.transaction(async () => {
    await users().create({ email: "a@b.c", role: "user" });
    failure = await LakesPool.connection().sharedPool().query("INSERT INTO users (email, role) VALUES ('x@y.z', 'user')").catch((error) => error);
  });

  expect(failure).toBeInstanceOf(ConnectionError);
  expect((failure as Error).message).toContain("waited 0.05 s for the SQLite database, which takes one writer at a time");
});

test(":memory: is one connection: queries made elsewhere wait while a transaction runs", async () => {
  useSqlite({ file: ":memory:" });
  await createUsers();

  const order: string[] = [];
  let outside: Promise<unknown> | undefined;
  await DB.transaction(async () => {
    await users().create({ email: "a@b.c", role: "user" });
    outside = LakesPool.connection().sharedPool().query("SELECT count(*) AS n FROM users").then((result) => {
      order.push(`read ${(result as { rows: { n: number }[] }).rows[0]!.n}`);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    order.push("commit");
  });
  await outside;

  expect(order).toEqual(["commit", "read 1"]);
});

test("a transaction connection is kept for the next transaction, and closed when it comes back broken", async () => {
  const pool = new SqlitePool(path.join(folder, `test-${++file}.db`), 2, 5);
  const first = await pool.connect();
  await first.query("BEGIN");
  await first.query("COMMIT");
  first.release();
  expect(pool.idleCount).toBe(1);

  const second = await pool.connect();
  expect(pool.idleCount).toBe(0);
  await second.query("BEGIN");
  // given back inside its transaction: closed (which rolls it back), and the turn of writing goes on
  second.release();
  expect(pool.totalCount).toBe(0);
  await pool.query("CREATE TABLE t (id INTEGER)");
  await pool.end();
});

test("a write waiting for its turn when the database is closed fails with LakesORM's error", async () => {
  const pool = new SqlitePool(path.join(folder, `test-${++file}.db`), 2, 5);
  await pool.query("CREATE TABLE t (id INTEGER)");
  const transaction = await pool.connect();
  await transaction.query("BEGIN");
  const waiting = pool.query("INSERT INTO t (id) VALUES (1)");
  await pool.end();
  await transaction.query("COMMIT");
  transaction.release();
  await expect(waiting).rejects.toThrow("LakesORM: the SQLite database was closed (DB.disconnect())");
});

// ---- errors ----

test("SQLite's failures become LakesORM's errors, which name the table and column, never a value", async () => {
  useSqlite(newFile());
  await createUsers();
  await users().create({ email: "a@b.c", role: "user" });

  const duplicate = await users().create({ email: "a@b.c", role: "user" }).catch((error) => error);
  expect(duplicate).toBeInstanceOf(QueryError);
  expect(duplicate.message).toBe("LakesORM: query failed: a row with the same value already exists on users (email): the column must be unique.");
  expect(duplicate.table).toBe("users");
  expect(duplicate.column).toBe("email");
  expect(duplicate.code).toBe("SQLITE_CONSTRAINT_UNIQUE");

  const missing = await DB.rawQuery("SELECT * FROM missing_table").catch((error) => error);
  expect(missing).toBeInstanceOf(QueryError);
  expect(missing.message).toContain("no such table: missing_table");
  expect(missing.sql).toBe("SELECT * FROM missing_table");
  expect(missing.code).toBe("SQLITE_ERROR");
});

test("a file in a folder that doesn't exist is a ConnectionError that says what to check", async () => {
  useSqlite({ file: path.join(folder, "no-such-folder", "app.db") });
  const failure = await DB.rawQuery("SELECT 1").catch((error) => error);
  expect(failure).toBeInstanceOf(ConnectionError);
  expect(failure.message).toContain("can't be opened: check that its folder exists and can be written");
});
