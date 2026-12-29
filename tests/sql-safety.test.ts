import { expect, test } from "bun:test";
import { DB } from "../src/database/lakes/models/table";
import { QueryBuilder } from "../src/database/lakes/builder/query-builder";
import { UpsertQueryBuilder } from "../src/database/lakes/builder/query-mutations";
import { CreateTableBuilder, DeleteTableBuilder } from "../src/database/lakes/builder/query-schema";
import { LakesError } from "../src/database/lakes/tools/lakes-error";

process.env.DB_DRIVER = "pgsql";

interface User { readonly id?: number; email?: string; age?: number; deletedAt?: Date | null }
interface OrderItem { readonly id?: number; orderId: number }

const sql = (text: string) => text.replace(/\s+/g, " ").trim();
const users = () => new QueryBuilder<User>("users");

// ---- values that are missing or null ----

test("where() refuses undefined instead of shifting the later placeholders", () => {
  expect(() => users().where("email", undefined).where("age", 5)).toThrow(LakesError);
  expect(() => users().where("email", undefined)).toThrow("whereNull('email')");
  expect(() => users().whereIn("email", [undefined, "a"])).toThrow(LakesError);

  // an update whose id is missing must not fall back on another row
  expect(() => DB.table<User>("users").updateQuery().set({ age: 7 }).where("id", undefined as never).build()).toThrow(LakesError);
});

test("where(column, null) means IS NULL, and != null means IS NOT NULL", () => {
  const built = users().where("deletedAt", null).where("age", 5).build();
  expect(sql(built.sql)).toBe("SELECT * FROM users WHERE deleted_at IS NULL AND age = $1");
  expect(built.params).toEqual([5]);

  expect(sql(users().where("deletedAt", "!=", null).build().sql)).toBe("SELECT * FROM users WHERE deleted_at IS NOT NULL");
  expect(() => users().where("age", ">", null as never)).toThrow("whereNull()");
});

test("placeholders and params stay in step across where, whereIn and whereNull", () => {
  const built = users().where("email", "a@b.c").whereNull("deletedAt").whereIn("id", [1, 2]).where("age", ">", 18).build();
  expect(sql(built.sql)).toBe("SELECT * FROM users WHERE email = $1 AND deleted_at IS NULL AND age > $4 AND id IN ($2, $3)");
  expect(built.params).toEqual(["a@b.c", 1, 2, 18]);
});

// ---- what can't be a parameter is checked ----

test("ORDER BY direction, LIMIT and OFFSET can't carry SQL", () => {
  expect(() => users().orderBy("id", "DESC; DROP TABLE users --" as never)).toThrow(LakesError);
  expect(() => users().limit("1; DROP TABLE users" as never)).toThrow(LakesError);
  expect(() => users().offset(-1)).toThrow(LakesError);
  expect(() => users().forPage(Number("x"))).toThrow(LakesError);
  expect(sql(users().orderBy("id", "desc" as never).limit(10).offset(20).build().sql)).toBe("SELECT * FROM users ORDER BY id DESC LIMIT 10 OFFSET 20");
});

test("operators are checked, and the ones where() can't use say what to use instead", () => {
  expect(() => users().where("age", "= 1 OR 1=1 --" as never, 5)).toThrow(LakesError);
  expect(() => users().where("age", "IN", 5)).toThrow("whereIn(");
  expect(() => users().where("age", "->>", 5)).toThrow("whereJsonEquals(");
  expect(sql(users().where("email", "like" as never, "%a%").build().sql)).toBe("SELECT * FROM users WHERE email LIKE $1");
});

test("column and table names can't carry SQL, from a query or from the keys of a row", () => {
  const anyTable = DB.table("users");
  expect(() => anyTable.where("id = 1 OR 1=1 --", 1)).toThrow(LakesError);
  expect(() => anyTable.query().orderBy("id; DROP TABLE users")).toThrow(LakesError);
  expect(() => anyTable.query().select("id, (SELECT password FROM admins)")).toThrow(LakesError);
  expect(() => anyTable.createQuery().values({ "email) VALUES ('x'); --": "x" }).build()).toThrow(LakesError);
  // the table name is checked when a query is made from it
  expect(() => DB.table("users; DROP TABLE users").query()).toThrow(LakesError);

  // what is allowed: a name, table.name, * and table.*
  expect(sql(anyTable.query().select("users.id", "email").build().sql)).toBe("SELECT users.id, email FROM users");
});

test("an encrypted column (random IV) can't be searched: where() says so instead of matching nothing", () => {
  const table = DB.table<User>("users", { encryptedColumns: ["email"] });
  expect(() => table.where("email", "a@b.c")).toThrow("encrypted column");
  expect(() => table.query().whereIn("email", ["a@b.c"])).toThrow("encrypted column");
});

// ---- statements that were invalid or too wide ----

test("every statement writes the snake_case table name", () => {
  const items = DB.table<OrderItem>("orderItems");
  expect(sql(items.createQuery().values({ orderId: 1 }).build().sql)).toStartWith("INSERT INTO order_items ");
  expect(sql(items.insertQuery().values([{ orderId: 1 }]).build().sql)).toStartWith("INSERT INTO order_items ");
  expect(sql(items.upsertQuery().values([{ orderId: 1 }]).conflictOn("orderId").build().sql)).toStartWith("INSERT INTO order_items ");
  expect(sql(new DeleteTableBuilder("orderItems").build().sql)).toBe("DROP TABLE IF EXISTS order_items CASCADE");
});

test("an upsert with nothing to update keeps the existing row (DO NOTHING)", () => {
  const built = new UpsertQueryBuilder<{ id: number }>("users", []).withTimestamps(false).values([{ id: 1 }]).conflictOn("id").build();
  expect(sql(built.sql)).toBe("INSERT INTO users (id) VALUES ($1) ON CONFLICT (id) DO NOTHING RETURNING *");
});

test("update() and delete() of a query without where() are refused; updateQuery()/deleteQuery().all() do that", () => {
  const table = DB.table<User>("users");
  expect(() => table.query().buildUpdate({ age: 3 })).toThrow("updateQuery().set(...).all()");
  expect(() => table.query().buildDelete()).toThrow("deleteQuery().all()");
  expect(sql(table.deleteQuery().all().build().sql)).toBe("DELETE FROM users");
});

test("update() with updatedAt: undefined still sets updated_at = NOW()", () => {
  const built = DB.table<User & { updatedAt?: Date }>("users", { timestamps: true }).where("id", 1).buildUpdate({ age: 3, updatedAt: undefined });
  expect(sql(built.sql)).toBe("UPDATE users SET age = $2, updated_at = NOW() WHERE id = $1 RETURNING users.*");
});

test("a foreign key's column is snake_case and quoted, like the column it belongs to", () => {
  const built = new CreateTableBuilder<{ orderId: number }>("payments")
    .addColumn("orderId", "INT", { foreignKey: { table: "order" as never, column: "orderId" } as never })
    .build();
  expect(sql(built.sql)).toContain('"order_id" INT REFERENCES orders ("order_id")');
});

test("a foreign key's table follows the naming strategy: snake_case, and an s only where it goes", () => {
  const built = new CreateTableBuilder<{ categoryId: number; orderItemId: number }>("products")
    .addColumn("categoryId", "INT", { foreignKey: { table: "category" as never, column: "id" } as never })
    .addColumn("orderItemId", "INT", { foreignKey: { table: "orderItem" as never, column: "id" } as never })
    .build();
  expect(sql(built.sql)).toContain('"category_id" INT REFERENCES categories ("id")');
  expect(sql(built.sql)).toContain('"order_item_id" INT REFERENCES order_items ("id")');
});
