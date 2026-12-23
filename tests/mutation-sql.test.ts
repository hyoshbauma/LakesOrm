import { beforeEach, expect, test } from "bun:test";
import { CreateBuilder, DeleteQueryBuilder, UpdateBuilder, UpsertQueryBuilder } from "../src/database/lakes/builder/query-mutations";
import { CryptoAes256C } from "../src/database/lakes/tools/crypto";

process.env.DB_CONNECTION = "pgsql";

// encrypted columns need APP_KEY: 32 random bytes, base64-encoded
const KEY = Buffer.alloc(32, 7).toString("base64");
beforeEach(() => { process.env.APP_KEY = KEY; });

interface User { id: number; firstName: string; lastName: string; telephone: string }

// collapse runs of whitespace so the assertions do not depend on spacing
const sql = (text: string) => text.replace(/\s+/g, " ").trim();

test("update and delete convert the where column to snake_case", () => {
  const update = new UpdateBuilder<User>("users", []).set("lastName", "x").where("firstName", "=", "a").build();
  expect(sql(update.sql)).toBe("UPDATE users SET last_name = $2, updated_at = NOW() WHERE first_name = $1 RETURNING users.*");
  expect(update.params).toEqual(["a", "x"]);

  const remove = new DeleteQueryBuilder<User>("users").where("firstName", "=", "a").build();
  expect(sql(remove.sql)).toBe("DELETE FROM users WHERE first_name = $1");
  expect(remove.params).toEqual(["a"]);
});

test("an update without set() is refused", () => {
  expect(() => new UpdateBuilder<User>("users", []).where("id", "=", 1).build()).toThrow("at least one column to set");
});

test("delete reports the number of deleted rows", async () => {
  const builder = new DeleteQueryBuilder<User>("users").where("id", ">", 0);
  (builder as any).lakesOrm = { driver: "pgsql", db: { query: async () => ({ rows: [], rowCount: 3 }) } };

  expect(await builder.execute()).toBe(3);
});

test("upsert needs rows and conflict columns", () => {
  expect(() => new UpsertQueryBuilder<User>("users", []).values([]).build()).toThrow("needs at least one row");
  expect(() => new UpsertQueryBuilder<User>("users", []).values([{ firstName: "a" } as User]).build()).toThrow("conflictOn");
});

test("upsert updates the snake_case columns when doUpdateSet() is not called", () => {
  const built = new UpsertQueryBuilder<User>("users", [])
    .values([{ firstName: "a", telephone: "1" } as User])
    .conflictOn("telephone")
    .build();

  expect(sql(built.sql)).toBe(
    'INSERT INTO users (first_name, telephone) VALUES ($1, $2) ON CONFLICT (telephone) DO UPDATE SET first_name = EXCLUDED.first_name, telephone = EXCLUDED.telephone, updated_at = NOW() RETURNING *',
  );
});

test("the upsert fallback keeps the existing id and sets updated_at only once", () => {
  const built = new UpsertQueryBuilder<User & { updatedAt: Date }>("users", [])
    .values([{ id: 7, telephone: "1", updatedAt: new Date() } as User & { updatedAt: Date }])
    .conflictOn("telephone")
    .build();

  expect(sql(built.sql)).toEndWith(
    'ON CONFLICT (telephone) DO UPDATE SET telephone = EXCLUDED.telephone, updated_at = NOW() RETURNING *',
  );
});

test("an upsert with nothing left to update is still valid SQL", () => {
  const built = new UpsertQueryBuilder<User>("users", []).values([{ id: 7 } as User]).conflictOn("id").build();

  expect(sql(built.sql)).toEndWith('ON CONFLICT (id) DO UPDATE SET updated_at = NOW() RETURNING *');
});

test("doUpdateSet() does not assign updated_at twice", () => {
  const built = new UpsertQueryBuilder<User & { updatedAt: Date }>("users", [])
    .values([{ firstName: "a", telephone: "1" } as User & { updatedAt: Date }])
    .conflictOn("telephone")
    .doUpdateSet("firstName", "updatedAt")
    .build();

  expect(sql(built.sql)).toEndWith("DO UPDATE SET first_name = EXCLUDED.first_name, updated_at = NOW() RETURNING *");
});

test("CreateBuilder.set() converts and encrypts like values()", () => {
  const builder = new CreateBuilder<User>("users", ["telephone"]).set("telephone", "123");
  const built = builder.build();

  expect(sql(built.sql)).toBe("INSERT INTO users (telephone) VALUES ($1) RETURNING *");
  expect(built.params[0]).not.toBe("123");
  expect(new CryptoAes256C(Buffer.from(KEY, "base64")).decrypt(built.params[0] as string)).toBe("123");
});

// ---------- the rewritten write builders ----------

test("update and delete take the same where() family as a SELECT", () => {
  const update = new UpdateBuilder<User>("users", [])
    .set({ lastName: "x", telephone: "1" })
    .where("firstName", "a")
    .whereIn("id", [1, 2])
    .whereNotNull("telephone")
    .build();
  expect(sql(update.sql)).toBe(
    "UPDATE users SET last_name = $4, telephone = $5, updated_at = NOW() WHERE first_name = $1 AND telephone IS NOT NULL AND id IN ($2, $3) RETURNING users.*",
  );
  expect(update.params).toEqual(["a", 1, 2, "x", "1"]);

  const remove = new DeleteQueryBuilder<User>("users").where("id", ">", 3).whereNull("lastName").build();
  expect(sql(remove.sql)).toBe("DELETE FROM users WHERE id > $1 AND last_name IS NULL");
  expect(remove.params).toEqual([3]);
});

test("set() takes one column or an object, and later values win", () => {
  const built = new UpdateBuilder<User>("users", []).withTimestamps(false)
    .set("lastName", "x").set({ lastName: "y", telephone: "2" }).where("id", 1).build();
  expect(sql(built.sql)).toBe("UPDATE users SET last_name = $2, telephone = $3 WHERE id = $1 RETURNING users.*");
  expect(built.params).toEqual([1, "y", "2"]);
});

test("update and delete without where() are refused unless all() says so", () => {
  expect(() => new UpdateBuilder<User>("users", []).set("lastName", "x").build())
    .toThrow("updateQuery() without where() would change every row of users; call all() if that is meant");
  expect(() => new DeleteQueryBuilder<User>("users").build())
    .toThrow("deleteQuery() without where() would change every row of users");

  const update = new UpdateBuilder<User>("users", []).withTimestamps(false).set("lastName", "x").all().build();
  expect(sql(update.sql)).toBe("UPDATE users SET last_name = $1 RETURNING users.*");
  expect(sql(new DeleteQueryBuilder<User>("users").all().build().sql)).toBe("DELETE FROM users");

  // an empty whereIn() is a condition: it matches no row, so it is allowed
  expect(sql(new DeleteQueryBuilder<User>("users").whereIn("id", []).build().sql)).toBe("DELETE FROM users WHERE FALSE");
});

test("update and delete encrypt their encrypted columns' values in where()", () => {
  const remove = new DeleteQueryBuilder<User>("users", ["telephone"]).whereNotNull("telephone").build();
  expect(sql(remove.sql)).toBe("DELETE FROM users WHERE telephone IS NOT NULL");

  const update = new UpdateBuilder<User>("users", ["telephone"]).withTimestamps(false).set("telephone", "243").where("id", 1).build();
  expect(update.params[0]).toBe(1);
  expect(update.params[1]).not.toBe("243");
});

test("create writes DEFAULT VALUES when no column is set, and leaves undefined ones out", () => {
  expect(new CreateBuilder<User>("users", []).build()).toEqual({ sql: "INSERT INTO users DEFAULT VALUES RETURNING *", params: [] });

  const built = new CreateBuilder<User>("users", []).values({ firstName: "a", lastName: undefined }).set("telephone", "1").build();
  expect(built).toEqual({ sql: "INSERT INTO users (first_name, telephone) VALUES ($1, $2) RETURNING *", params: ["a", "1"] });
});
