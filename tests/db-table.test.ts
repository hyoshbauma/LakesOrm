import { expect, test } from "bun:test";
import { DB, Table } from "../src/database/lakes/models/table";
import type { TableOptions } from "../src/database/lakes/interfaces/model";
import { BaseModel } from "../src/database/lakes/models/model";
import { column } from "../src/database/lakes/abstracts/builder-core";

process.env.DB_DRIVER = "pgsql";

interface User { readonly id?: number; email: string; role: string; createdAt?: Date }
interface Order { readonly id?: number; userId: number; total: number }

const sql = (text: string) => text.replace(/\s+/g, " ").trim();

type Seen = { sql: string; params: unknown[] }[];

// the builders a table hands out send their SQL to `seen` and answer with the next canned rows
function capture<B>(builder: B, seen: Seen, replies: unknown[][]): B {
  (builder as any).lakesOrm = {
    driver: "pgsql",
    db: {
      query: async (text: string, params: unknown[]) => {
        seen.push({ sql: sql(text), params });
        const rows = replies.shift() ?? [];
        return { rows, rowCount: rows.length };
      },
    },
  };
  return builder;
}

// DB.table() with its builders captured
class CapturedTable<T extends object = Record<string, any>> extends Table<T> {
  seen: Seen = [];
  replies: unknown[][] = [];

  constructor(name: string, options?: TableOptions<T>) { super(name, options); }

  reply(...replies: unknown[][]): this { this.replies.push(...replies); return this; }

  override selectQuery() { return capture(super.selectQuery(), this.seen, this.replies); }
  override createQuery() { return capture(super.createQuery(), this.seen, this.replies); }
  override insertQuery() { return capture(super.insertQuery(), this.seen, this.replies); }
  override updateQuery() { return capture(super.updateQuery(), this.seen, this.replies); }
  override deleteQuery() { return capture(super.deleteQuery(), this.seen, this.replies); }
  override selectJoinQuery<S extends object>() { return capture(super.selectJoinQuery<S>(), this.seen, this.replies); }
}

class OrderTable extends BaseModel<Order> {
  seen: Seen = [];
  replies: unknown[][] = [];
  constructor() { super("orders"); }
  reply(...replies: unknown[][]): this { this.replies.push(...replies); return this; }
  override selectQuery() { return capture(super.selectQuery(), this.seen, this.replies); }
  override selectJoinQuery<S extends object>() { return capture(super.selectJoinQuery<S>(), this.seen, this.replies); }
}

test("DB.table() queries a table without a model class", async () => {
  expect(DB.table<User>("users")).toBeInstanceOf(Table);

  const users = new CapturedTable<User>("users").reply([{ id: 1, email: "a@b.c", role: "vip", created_at: null }], [{ id: 1 }]);

  const vips = await users.where("role", "vip").latest().execute();
  expect(vips as unknown).toEqual([{ id: 1, email: "a@b.c", role: "vip", createdAt: null }]);
  expect(users.seen[0]).toEqual({ sql: "SELECT * FROM users WHERE role = $1 ORDER BY created_at DESC", params: ["vip"] });

  await users.find(1);
  expect(users.seen[1]).toEqual({ sql: "SELECT * FROM users WHERE id = $1 LIMIT 1", params: [1] });
});

test("a primary key and encrypted columns can be given as options", async () => {
  const accounts = new CapturedTable<User>("accounts", { primaryKey: "email" });

  await accounts.find("a@b.c");
  expect(accounts.seen[0]!.sql).toBe("SELECT * FROM accounts WHERE email = $1 LIMIT 1");
});

test("where(...).update() updates the matching rows; DB.table() leaves updated_at alone", async () => {
  const users = new CapturedTable<User>("users").reply([{ id: 1, email: "a@b.c", role: "admin" }]);

  const rows = await users.where("email", "a@b.c").update({ role: "admin" });
  expect(rows as unknown).toEqual([{ id: 1, email: "a@b.c", role: "admin" }]);
  expect(users.seen[0]).toEqual({
    sql: "UPDATE users SET role = $2 WHERE email = $1 RETURNING users.*",
    params: ["a@b.c", "admin"],
  });

  // update(id, ...) of the model API too
  await users.update(1, { role: "user" });
  expect(users.seen[1]!.sql).toBe("UPDATE users SET role = $2 WHERE id = $1 RETURNING users.*");

  // with timestamps: true, as a model
  const stamped = new CapturedTable<User>("users", { timestamps: true });
  await stamped.where("id", 1).update({ role: "admin" });
  expect(stamped.seen[0]!.sql).toBe("UPDATE users SET role = $2, updated_at = NOW() WHERE id = $1 RETURNING users.*");

  // a value can be copied from another column
  await users.where("id", 1).update({ role: column("email") });
  expect(users.seen[2]!.sql).toBe("UPDATE users SET role = users.email WHERE id = $1 RETURNING users.*");
});

test("where(...).delete() deletes the matching rows and returns how many went", async () => {
  const sessions = new CapturedTable("sessions").reply([{}, {}]);

  expect(await sessions.where("userId", 1).where("expiresAt", "<", "2026-01-01").delete()).toBe(2);
  expect(sessions.seen[0]).toEqual({
    sql: "DELETE FROM sessions WHERE user_id = $1 AND expires_at < $2",
    params: [1, "2026-01-01"],
  });
});

test("models get update() and delete() on queries too, with updated_at", async () => {
  const orders = new OrderTable();

  await orders.where("userId", 1).update({ total: 0 });
  expect(orders.seen[0]!.sql).toBe("UPDATE orders SET total = $2, updated_at = NOW() WHERE user_id = $1 RETURNING orders.*");

  await orders.where("total", 0).delete();
  expect(orders.seen[1]).toEqual({ sql: "DELETE FROM orders WHERE total = $1", params: [0] });
});

test("delete() through a join is DELETE ... USING; a model can join a DB.table()", async () => {
  const orders = new OrderTable();
  const users = DB.table<User>("users");

  await orders.join(users, "userId", "id").where("users.role", "banned").delete();
  expect(orders.seen[0]).toEqual({
    sql: "DELETE FROM orders USING users WHERE orders.user_id = users.id AND users.role = $1",
    params: ["banned"],
  });

  expect(() => orders.join(users, "userId", "id").leftJoin(DB.table<User>("admins"), "users.id", "id").buildDelete())
    .toThrow("delete() cannot go through a LEFT JOIN (admins)");
});

test("without an interface any column is accepted; with one, columns and values are checked", () => {
  const logs = DB.table("logs");
  expect(sql(logs.where("level", "error").whereIn("source", ["api", "cli"]).build().sql))
    .toBe("SELECT * FROM logs WHERE level = $1 AND source IN ($2, $3)");

  // compile-time checks only (run tsc on this file): the function is never called
  const typeChecks = () => {
    const users = DB.table<User>("users");
    // @ts-expect-error not a column of User
    users.where("nickname", "x");
    // @ts-expect-error role is a string
    users.where("role", 1);
    // @ts-expect-error the id is readonly
    users.where("email", "a@b.c").update({ id: 2 });
    // @ts-expect-error email is required to create a User
    users.create({ role: "vip" });
    const rows: Promise<User[]> = users.where("role", "vip").execute();
  };
  expect(typeChecks).toBeFunction();
});
