import { expect, test } from "bun:test";
import { PgDialect } from "../src/database/lakes/dialects/pg-dialect";
import { dialectFor } from "../src/database/lakes/dialects/dialects";
import { QueryBuilder } from "../src/database/lakes/builder/query-builder";
import { QueryWithBuilder } from "../src/database/lakes/builder/query-relationship";
import { UpsertQueryBuilder } from "../src/database/lakes/builder/query-mutations";
import { AlterTableBuilder, CreateTableBuilder, DeleteTableBuilder } from "../src/database/lakes/builder/query-schema";
import type { Dialect } from "../src/database/lakes/interfaces/dialect";

process.env.DB_DRIVER = "pgsql";

const sql = (text: string) => text.replace(/\s+/g, " ").trim();

// a dialect whose every piece of SQL is marked, to see that the builders take it from their connection's dialect
const marked: Dialect = {
  driver: "test",
  now: () => "NOW_X",
  columnType: (type) => `TYPE_X(${type})`,
  columnDefault: (expression) => `DEFAULT_X(${expression})`,
  autoIncrementKey: () => "KEY_X",
  dropTable: (table) => `DROP_X ${table}`,
  alterTable: (table, adds, drops) => `ALTER_X ${table} [${adds.join(" | ")}] [${drops.join(" | ")}]`,
  operator: (operator) => `OP_X(${operator})`,
  returningAll: (table) => `ALL_X(${table})`,
  jsonContains: (column, param) => `CONTAINS_X(${column}, ${param})`,
  jsonText: (column, keys) => `TEXT_X(${column}, ${keys.join(", ")})`,
  olderThan: (column, minutes) => `OLDER_X(${column}, ${minutes})`,
};

const withDialect = <B>(builder: B, dialect: Dialect): B => {
  Object.defineProperty((builder as any).connection, "dialect", { value: dialect });
  return builder;
};

test("PostgreSQL is the dialect of pgsql, and of a driver not set (the query then fails on the driver)", () => {
  expect(dialectFor("pgsql")).toBeInstanceOf(PgDialect);
  expect(dialectFor(undefined)).toBeInstanceOf(PgDialect);
  expect(new QueryBuilder("users")["connection"].dialect.driver).toBe("pgsql");
});

test("PgDialect writes PostgreSQL's SQL", () => {
  const pg = new PgDialect();
  expect(pg.now()).toBe("NOW()");
  expect(pg.columnType("TIMESTAMP WITH TIME ZONE")).toBe("TIMESTAMP WITH TIME ZONE");
  expect(pg.columnDefault(5)).toBe("5");
  expect(pg.autoIncrementKey()).toBe("SERIAL PRIMARY KEY");
  expect(pg.dropTable("users")).toBe("DROP TABLE IF EXISTS users CASCADE");
  expect(pg.alterTable("users", ['ADD COLUMN "a" TEXT'], ['DROP COLUMN "b"'])).toBe('ALTER TABLE users ADD COLUMN "a" TEXT, \nDROP COLUMN "b";');
  expect(pg.alterTable("users", [], ['DROP COLUMN "b"'])).toBe('ALTER TABLE users DROP COLUMN "b";');
  expect(pg.jsonContains("settings", "$1")).toBe("settings @> $1::jsonb");
  expect(pg.jsonText("settings", ["$1", "$2"])).toBe("settings -> $1::text ->> $2::text");
  expect(pg.olderThan("locked_at", 10)).toBe("locked_at < NOW() - INTERVAL '10 minutes'");
  expect(pg.operator("ILIKE")).toBe("ILIKE");
  expect(pg.returningAll("users")).toBe("users.*");
});

test("the query builders take JSON conditions and updated_at from their connection's dialect", () => {
  const select = withDialect(new QueryBuilder<any>("users"), marked).whereJsonContains("settings", { a: 1 }).whereJsonEquals("settings", ["a", "b"], 3).build();
  expect(sql(select.sql)).toBe("SELECT * FROM users WHERE CONTAINS_X(settings, $1) AND TEXT_X(settings, $2, $3) = $4");
  expect(select.params).toEqual(['{"a":1}', "a", "b", 3]);

  const related = withDialect(new QueryWithBuilder<any>("users"), marked).whereJsonContains("settings", [1]).build();
  expect(sql(related[0]!.sql)).toContain("CONTAINS_X(settings, $1)");

  const update = withDialect(new QueryBuilder<any>("users"), marked).withTimestamps(true).where("id", 1).buildUpdate({ age: 3 });
  expect(sql(update.sql)).toBe("UPDATE users SET age = $2, updated_at = NOW_X WHERE id OP_X(=) $1 RETURNING ALL_X(users)");

  const like = withDialect(new QueryBuilder<any>("users"), marked).where("email", "ILIKE", "%a%").build();
  expect(sql(like.sql)).toBe("SELECT * FROM users WHERE email OP_X(ILIKE) $1");

  const upsert = withDialect(new UpsertQueryBuilder<any>("users", []), marked).withTimestamps(true).values([{ id: 1, email: "a" }]).conflictOn("id").build();
  expect(sql(upsert.sql)).toContain("updated_at = NOW_X");
});

test("the schema builders take types, defaults, ALTER TABLE and DROP TABLE from their connection's dialect", () => {
  const create = withDialect(new CreateTableBuilder<any>("users"), marked).addColumn("createdAt", "TIMESTAMP", { defaultFn: "NOW()" }).build();
  expect(sql(create.sql)).toBe('CREATE TABLE "users" ( "created_at" TYPE_X(TIMESTAMP) DEFAULT DEFAULT_X(NOW()) );');

  const alter = withDialect(new AlterTableBuilder<any>("users"), marked).addColumn("a", "TEXT", { nullable: true }).dropColumn("b").build();
  expect(sql(alter.sql)).toBe('ALTER_X users [ADD COLUMN "a" TYPE_X(TEXT)] [DROP COLUMN "b"]');

  expect(withDialect(new DeleteTableBuilder("users"), marked).build().sql).toBe("DROP_X users");
});
