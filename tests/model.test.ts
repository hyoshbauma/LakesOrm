import { expect, test } from "bun:test";
import { BaseModel } from "../src/database/lakes/models/model";
import type { Relation } from "../src/database/lakes/interfaces/belongto";
import { column } from "../src/database/lakes/abstracts/builder-core";

process.env.DB_DRIVER = "pgsql";

// shaped like the interfaces the table template generates: a readonly, optional id
interface User { readonly id?: number; firstName: string; email: string; role: string; settings?: Record<string, unknown> | null; deletedAt?: Date | null; createdAt?: Date }
interface Order { readonly id?: number; userId: number; total: number }

// collapse runs of whitespace so the assertions do not depend on spacing
const sql = (text: string) => text.replace(/\s+/g, " ").trim();

type Seen = { sql: string; params: unknown[] }[];

// every builder a model hands out sends its SQL to `seen` and answers with the next canned rows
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

abstract class Captured<T extends object> extends BaseModel<T> {
  seen: Seen = [];
  replies: unknown[][] = [];

  reply(...replies: unknown[][]): this { this.replies.push(...replies); return this; }

  override selectQuery() { return capture(super.selectQuery(), this.seen, this.replies); }
  override selectWithQuery() { return capture(super.selectWithQuery(), this.seen, this.replies); }
  override createQuery() { return capture(super.createQuery(), this.seen, this.replies); }
  override updateQuery() { return capture(super.updateQuery(), this.seen, this.replies); }
  override deleteQuery() { return capture(super.deleteQuery(), this.seen, this.replies); }
  override selectJoinQuery<S extends object>() { return capture(super.selectJoinQuery<S>(), this.seen, this.replies); }
  override insertUsingQuery() { return capture(super.insertUsingQuery(), this.seen, this.replies); }
}

class UserTable extends Captured<User> {
  constructor() { super("users"); }

  orders() { return this.hasMany(OrderTable, "userId"); }
}

class OrderTable extends Captured<Order> {
  constructor() { super("orders"); }

  user() { return this.belongsTo(UserTable, "userId"); }
}

test("find(id) looks the row up by primary key", async () => {
  const users = new UserTable().reply([{ id: 1, first_name: "John" }]);

  expect(await users.find(1) as unknown).toEqual({ id: 1, firstName: "John" });
  expect(users.seen).toEqual([{ sql: "SELECT * FROM users WHERE id = $1 LIMIT 1", params: [1] }]);
});

test("find(id, columns) selects only those columns, and the primary key can be renamed", async () => {
  class Accounts extends Captured<User> {
    protected override primaryKey = "email" as const;
    constructor() { super("accounts"); }
  }
  const accounts = new Accounts();

  await accounts.find("a@b.c", ["id", "firstName"]);
  expect(accounts.seen[0]).toEqual({ sql: "SELECT id, first_name FROM accounts WHERE email = $1 LIMIT 1", params: ["a@b.c"] });
});

test("a row by another column is firstWhere(column, value); find() only takes a primary key", async () => {
  const users = new UserTable();

  // the older find(field, value) form was removed (type check only, never run)
  // @ts-expect-error
  const removed = () => users.find("email", "a@b.c");
  void removed;

  await users.firstWhere("email", "a@b.c");
  expect(users.seen[0]).toEqual({ sql: "SELECT * FROM users WHERE email = $1 LIMIT 1", params: ["a@b.c"] });
});

test("all() selects every row, or only the given columns", async () => {
  const users = new UserTable().reply([{ id: 1, first_name: "John" }]);

  expect(await users.all() as unknown).toEqual([{ id: 1, firstName: "John" }]);
  await users.all(["id", "email"]);
  expect(users.seen).toEqual([
    { sql: "SELECT * FROM users", params: [] },
    { sql: "SELECT id, email FROM users", params: [] },
  ]);
});

test("findOrFail and firstOrFail throw when there is no row", async () => {
  const users = new UserTable();

  expect(users.findOrFail(9)).rejects.toThrow("No query results for table [users] 9");
  expect(users.where("role", "admin").firstOrFail()).rejects.toThrow("No query results for table [users]");
});

test("findMany loads every id in one query, and nothing for no ids", async () => {
  const users = new UserTable();

  await users.findMany([1, 2]);
  expect(users.seen).toEqual([{ sql: "SELECT * FROM users WHERE id IN ($1, $2)", params: [1, 2] }]);

  expect(await users.findMany([])).toEqual([]);
  expect(users.seen).toHaveLength(1);
});

test("where takes an operator, or a value alone for =", async () => {
  const users = new UserTable();

  await users.where("role", "admin").where("id", ">", 3).whereNull("deletedAt").latest().execute();
  expect(users.seen[0]).toEqual({
    sql: "SELECT * FROM users WHERE role = $1 AND id > $2 AND deleted_at IS NULL ORDER BY created_at DESC",
    params: ["admin", 3],
  });
});

test("firstWhere, first, pluck and exists", async () => {
  const users = new UserTable().reply([], [{ email: "a@b.c" }, { email: "d@e.f" }], [{ count: "0" }]);

  expect(await users.firstWhere("email", "x@y.z")).toBeNull();
  expect(await users.pluck("email")).toEqual(["a@b.c", "d@e.f"]);
  expect(await users.where("role", "admin").exists()).toBe(false);

  expect(users.seen.map((s) => s.sql)).toEqual([
    "SELECT * FROM users WHERE email = $1 LIMIT 1",
    "SELECT email FROM users",
    "SELECT COUNT(*) FROM users WHERE role = $1",
  ]);
});

test("paginate counts, then loads one page", async () => {
  const users = new UserTable().reply([{ count: "31" }], [{ id: 16 }]);

  const page = await users.paginate(15, 2, users.where("role", "admin"));

  expect(page as unknown).toEqual({ data: [{ id: 16 }], total: 31, perPage: 15, currentPage: 2, lastPage: 3 });
  expect(users.seen.map((s) => s.sql)).toEqual([
    "SELECT COUNT(*) FROM users WHERE role = $1",
    "SELECT * FROM users WHERE role = $1 LIMIT 15 OFFSET 15",
  ]);
});

test("create sets every attribute it is given", async () => {
  const users = new UserTable();
  await users.create({ firstName: "John", email: "a@b.c", role: "admin" });
  expect(users.seen[0]).toEqual({ sql: "INSERT INTO users (first_name, email, role) VALUES ($1, $2, $3) RETURNING *", params: ["John", "a@b.c", "admin"] });
});

test("update sets the attributes on the row with that id and returns it", async () => {
  const users = new UserTable().reply([{ id: 1, first_name: "Jane" }]);

  expect(await users.update(1, { firstName: "Jane" }) as unknown).toEqual({ id: 1, firstName: "Jane" });
  expect(users.seen[0]).toEqual({
    sql: "UPDATE users SET first_name = $2, updated_at = NOW() WHERE id = $1 RETURNING users.*",
    params: [1, "Jane"],
  });
});

test("destroy deletes the ids in one query, and never runs without ids", async () => {
  const users = new UserTable().reply([{}, {}]);

  expect(await users.destroy([1, 2])).toBe(2);
  expect(users.seen[0]).toEqual({ sql: "DELETE FROM users WHERE id IN ($1, $2)", params: [1, 2] });

  expect(await users.destroy([])).toBe(0);
  expect(users.seen).toHaveLength(1);
});

test("firstOrCreate returns the match, or creates the row", async () => {
  const found = new UserTable().reply([{ id: 1, email: "a@b.c" }]);
  expect(await found.firstOrCreate({ email: "a@b.c" }, { firstName: "John", role: "user" }) as unknown).toEqual({ id: 1, email: "a@b.c" });
  expect(found.seen).toHaveLength(1);

  const missing = new UserTable().reply([], [{ id: 2 }]);
  await missing.firstOrCreate({ email: "a@b.c", deletedAt: null }, { firstName: "John", role: "user" });
  expect(missing.seen.map((s) => s.sql)).toEqual([
    "SELECT * FROM users WHERE email = $1 AND deleted_at IS NULL LIMIT 1",
    "INSERT INTO users (email, deleted_at, first_name, role) VALUES ($1, $2, $3, $4) RETURNING *",
  ]);
});

test("updateOrCreate updates the match by its primary key", async () => {
  const users = new UserTable().reply([{ id: 7, email: "a@b.c" }], [{ id: 7, first_name: "Jane" }]);

  await users.updateOrCreate({ email: "a@b.c" }, { firstName: "Jane", role: "admin" });
  expect(users.seen[1]).toEqual({
    sql: "UPDATE users SET first_name = $2, role = $3, updated_at = NOW() WHERE id = $1 RETURNING users.*",
    params: [7, "Jane", "admin"],
  });
});

test("writes are typed by the model's interface", () => {
  const users = new UserTable();

  // compile-time checks only (run tsc on this file): the function is never called
  const typeChecks = () => {
    // @ts-expect-error firstName and role are required by User
    users.create({ email: "a@b.c" });
    // @ts-expect-error not a column of User
    users.create({ firstName: "J", email: "a@b.c", role: "user", nickname: "J" });
    // @ts-expect-error id is readonly in User
    users.update(1, { id: 2 });
    // @ts-expect-error not a column of User
    users.update(1, { nickname: "J" });
    // @ts-expect-error role is missing: the created row would not be a whole User
    users.firstOrCreate({ email: "a@b.c" }, { firstName: "John" });
    // @ts-expect-error firstName and role are needed to create the row
    users.updateOrCreate({ email: "a@b.c" });
    // @ts-expect-error id is readonly: updateOrCreate could update it
    users.updateOrCreate({ email: "a@b.c" }, { firstName: "J", role: "user", id: 3 });

    // attributes that already make a whole User need no values
    users.firstOrCreate({ firstName: "John", email: "a@b.c", role: "user" });
    users.update(1, { role: "admin" });
  };

  expect(typeChecks).toBeFunction();
});

test("orderTable.withOnly(userTable.orders()) gives each order its user", async () => {
  const userTable = new UserTable().reply([{ id: 1, first_name: "John" }]);
  const orderTable = new OrderTable().reply([{ id: 10, user_id: 1 }]);

  const order = await orderTable.withOnly(userTable.orders()).where("id", 10).first();

  expect(order).toEqual({ id: 10, userId: 1, user: { id: 1, firstName: "John" } });
  expect(orderTable.seen[0]).toEqual({ sql: "SELECT * FROM orders WHERE id = $1 LIMIT 1", params: [10] });
  expect(userTable.seen[0]).toEqual({ sql: "SELECT * FROM users WHERE id IN ($1)", params: [1] });
});

test("userTable.with(orderTable.user()) gives each user their orders", async () => {
  const userTable = new UserTable().reply([{ id: 1 }, { id: 2 }]);
  const orderTable = new OrderTable().reply([{ id: 10, user_id: 1 }, { id: 11, user_id: 1 }]);

  expect(await userTable.with(orderTable.user()).execute()).toEqual([
    { id: 1, orders: [{ id: 10, userId: 1 }, { id: 11, userId: 1 }] },
    { id: 2, orders: [] },
  ]);
  expect(orderTable.seen[0]).toEqual({ sql: "SELECT * FROM orders WHERE user_id IN ($1, $2)", params: [1, 2] });

  const john = await new UserTable().reply([{ id: 1 }]).with(orderTable.user()).where("id", 1).first();
  expect(john).toEqual({ id: 1, orders: [] });
});

test("a relation from the model's own side loads as declared", async () => {
  const userTable = new UserTable().reply([{ id: 1 }]);
  const orderTable = new OrderTable().reply([{ id: 10, user_id: 1 }]);
  // the relation resolves the OrderTable class: hand it the capturing instance instead
  userTable.orders = () => (userTable as any).hasMany(orderTable, "userId");

  expect(await userTable.with(userTable.orders()).execute()).toEqual([{ id: 1, orders: [{ id: 10, userId: 1 }] }]);
});

test("a relation that does not involve the table is refused", () => {
  interface Invoice { readonly id?: number; userId: number; amount: number }
  class InvoiceTable extends Captured<Invoice> {
    constructor() { super("invoices"); }
    user() { return this.belongsTo(UserTable, "userId"); }
  }
  const userTable = new UserTable();
  const orderTable = new OrderTable();
  const invoiceTable = new InvoiceTable();

  // compile-time checks only (run tsc on this file): the function is never called
  const typeChecks = () => {
    // relations are typed by the two interfaces
    const ordersOfUser: Relation<User, Order> = userTable.orders();
    const userOfOrder: Relation<Order, User> = orderTable.user();

    // either side of the link is accepted
    orderTable.withOnly(ordersOfUser);
    userTable.with(userOfOrder);
    userTable.with(userTable.orders(), invoiceTable.user());

    // @ts-expect-error invoices -> users does not involve orders
    orderTable.with(invoiceTable.user());
    // @ts-expect-error users -> orders does not involve invoices
    invoiceTable.withOnly(userTable.orders());
  };
  expect(typeChecks).toBeFunction();

  // a relation written by hand has no types to check: it is refused when the query is built
  expect(() => orderTable.with(invoiceTable.user() as Relation))
    .toThrow("LakesORM: the relation between invoices and users does not involve orders");
});

test("relationship helpers accept the model class", () => {
  const relation = new UserTable().orders();

  expect(relation).toMatchObject({ type: "many", foreignKey: "userId", tableKey: "id" });
  expect(relation.targetModel).toBeInstanceOf(OrderTable);
});

test("selectJoinQuery<Schema>() joins tables of the project's schema, on an optional id too", async () => {
  interface Schema { user: User; order: Order }
  const orderTable = new OrderTable().reply([{ id: 10, user_id: 1, first_name: "John" }]);

  const builder = orderTable.selectJoinQuery<Schema>().innerJoin("user", "userId", "id").where("total", ">", 100);
  (builder as any).lakesOrm = (orderTable.selectQuery() as any).lakesOrm;

  expect(await builder.execute() as unknown).toEqual([{ id: 10, userId: 1, firstName: "John" }]);
  expect(orderTable.seen[0]).toEqual({
    sql: "SELECT *, orders.* FROM orders INNER JOIN users ON orders.user_id = users.id WHERE total > $1",
    params: [100],
  });

  // compile-time checks only (run tsc on this file): the function is never called
  const typeChecks = () => {
    // @ts-expect-error total is a number, firstName a string: they can't be joined
    orderTable.selectJoinQuery<Schema>().innerJoin("user", "total", "firstName");
    // @ts-expect-error not a table of the schema
    orderTable.selectJoinQuery<Schema>().innerJoin("product", "userId", "id");
    // the joined row has both tables' columns
    orderTable.selectJoinQuery<Schema>().leftJoin("user", "userId", "id").select("total", "firstName", "email");
  };
  expect(typeChecks).toBeFunction();
});

test("a column can carry its table: 'orders.id' on a join", async () => {
  interface Schema { user: User; order: Order }
  const orderTable = new OrderTable().reply([], [{ id: 10 }, { id: 11 }]);
  const join = () => {
    const builder = orderTable.selectJoinQuery<Schema>().innerJoin("user", "userId", "id");
    (builder as any).lakesOrm = (orderTable.selectQuery() as any).lakesOrm;
    return builder;
  };

  await join()
    .select("orders.id", "users.email")
    .where("orders.id", ">", 3)
    .whereIn("users.id", [1, 2])
    .whereNotNull("users.createdAt")
    .latest("orders.createdAt")
    .execute();
  expect(orderTable.seen[0]).toEqual({
    sql: "SELECT orders.id, users.email FROM orders INNER JOIN users ON orders.user_id = users.id"
      + " WHERE orders.id > $1 AND users.created_at IS NOT NULL AND users.id IN ($2, $3) ORDER BY orders.created_at DESC",
    params: [3, 1, 2],
  });

  // the column comes back under its own name
  expect(await join().pluck("orders.id")).toEqual([10, 11]);
  expect(orderTable.seen[1]?.sql).toBe("SELECT orders.id FROM orders INNER JOIN users ON orders.user_id = users.id");

  // compile-time checks only (run tsc on this file): the function is never called
  const typeChecks = () => {
    // @ts-expect-error the value is typed by the column: id is a number
    join().where("orders.id", "=", "3");
    // @ts-expect-error not a column of either table
    join().where("orders.nickname", "=", "J");
    // @ts-expect-error not a column of either table
    join().select("users.nickname");
    const ids: Promise<(number | undefined)[]> = join().pluck("orders.id");
  };
  expect(typeChecks).toBeFunction();
});

test("join(), leftJoin(), rightJoin() and crossJoin() join another model", async () => {
  interface Invoice { readonly id?: number; userId: number; amount: number }
  class InvoiceTable extends Captured<Invoice> { constructor() { super("invoices"); } }
  const userTable = new UserTable();
  const orderTable = new OrderTable().reply([{ id: 10, email: "a@b.c" }]);

  const rows = await orderTable.join(userTable, "orders.userId", "=", "users.id")
    .select("orders.id", "users.email")
    .where("total", ">", 100)
    .execute();
  expect(rows as unknown).toEqual([{ id: 10, email: "a@b.c" }]);
  expect(orderTable.seen[0]).toEqual({
    sql: "SELECT orders.id, users.email FROM orders INNER JOIN users ON orders.user_id = users.id WHERE total > $1",
    params: [100],
  });

  const sqlOf = (builder: { build(): { sql: string } }) => sql(builder.build().sql);

  // bare columns get their table, the operator defaults to =, and the model's class works too
  expect(sqlOf(orderTable.join(UserTable, "userId", "id")))
    .toBe("SELECT *, orders.* FROM orders INNER JOIN users ON orders.user_id = users.id");
  expect(sqlOf(userTable.leftJoin(orderTable, "id", "userId").whereNull("orders.id")))
    .toBe("SELECT *, users.* FROM users LEFT JOIN orders ON users.id = orders.user_id WHERE orders.id IS NULL");
  expect(sqlOf(orderTable.rightJoin(userTable, "userId", "!=", "id")))
    .toBe("SELECT *, orders.* FROM orders RIGHT JOIN users ON orders.user_id != users.id");
  expect(sqlOf(orderTable.crossJoin(userTable)))
    .toBe("SELECT *, orders.* FROM orders CROSS JOIN users");

  // joins chain: the next one can start from a column of a table joined before
  expect(sqlOf(orderTable.join(userTable, "userId", "id").leftJoin(new InvoiceTable(), "users.id", "userId")))
    .toBe("SELECT *, orders.* FROM orders INNER JOIN users ON orders.user_id = users.id LEFT JOIN invoices ON users.id = invoices.user_id");

  // compile-time checks only (run tsc on this file): the function is never called
  const typeChecks = () => {
    // @ts-expect-error total is a number, email a string: they can't be joined
    orderTable.join(userTable, "total", "email");
    // @ts-expect-error not a column of orders
    orderTable.join(userTable, "orders.nickname", "=", "users.id");
    // @ts-expect-error not a column of users
    orderTable.join(userTable, "userId", "=", "users.userId");
    // @ts-expect-error not a join operator
    orderTable.join(userTable, "userId", "LIKE", "id");
    // the joined row has both tables' columns; after a left join the joined ones can be null
    orderTable.join(userTable, "userId", "id").select("total", "email", "users.firstName");
    const totals: Promise<(number | null)[]> = userTable.leftJoin(orderTable, "id", "userId").pluck("total");
  };
  expect(typeChecks).toBeFunction();
});

test("update() through a join writes the queried table", async () => {
  const orderTable = new OrderTable().reply([{ id: 3, user_id: 1, total: 0 }]);
  const userTable = new UserTable();

  const rows = await orderTable.join(userTable, "userId", "id")
    .where("users.role", "vip")
    .update({ total: 0, userId: column("users.id") });
  expect(rows as unknown).toEqual([{ id: 3, userId: 1, total: 0 }]);
  expect(orderTable.seen[0]).toEqual({
    sql: "UPDATE orders SET user_id = users.id, total = $2, updated_at = NOW() FROM users WHERE orders.user_id = users.id AND users.role = $1 RETURNING orders.*",
    params: ["vip", 0],
  });

  // crossJoin has no ON; a left join cannot be written as UPDATE ... FROM
  expect(sql(orderTable.crossJoin(userTable).where("email", "a@b.c").buildUpdate({ total: 1 }).sql))
    .toBe("UPDATE orders SET total = $2, updated_at = NOW() FROM users WHERE email = $1 RETURNING orders.*");
  expect(() => userTable.leftJoin(orderTable, "id", "userId").buildUpdate({ role: "x" }))
    .toThrow("update() cannot go through a LEFT JOIN (orders)");

  const typeChecks = () => {
    // @ts-expect-error email is a column of users, not of the updated orders
    orderTable.join(userTable, "userId", "id").update({ email: "x" });
    // @ts-expect-error the id is readonly
    orderTable.join(userTable, "userId", "id").update({ id: 4 });
    // @ts-expect-error total is a number, users.email a string
    orderTable.join(userTable, "userId", "id").update({ total: column("users.email") });
    // @ts-expect-error not a column of the query
    orderTable.join(userTable, "userId", "id").update({ total: column("users.credit") });
  };
  expect(typeChecks).toBeFunction();
});

test("insertUsing() inserts the rows a query selects", async () => {
  const orderTable = new OrderTable().reply([{ id: 7, user_id: 1, total: 0 }]);
  const userTable = new UserTable();

  const rows = await orderTable.insertUsing(["userId"], userTable.select("id").where("role", "vip"), { total: 0 });
  expect(rows as unknown).toEqual([{ id: 7, userId: 1, total: 0 }]);
  expect(orderTable.seen[0]).toEqual({
    sql: "INSERT INTO orders (user_id, total) SELECT source.*, $2 FROM (SELECT id FROM users WHERE role = $1) AS source RETURNING *",
    params: ["vip", 0],
  });

  // without constants the query is used as it is
  await orderTable.insertUsing(["userId", "total"], userTable.select("id", "id").where("role", "vip"));
  expect(orderTable.seen[1]!.sql).toBe("INSERT INTO orders (user_id, total) SELECT id, id FROM users WHERE role = $1 RETURNING *");

  // @ts-expect-error no columns for the selected one: refused by the compiler, and at run time
  expect(orderTable.insertUsing([], userTable.select("id"))).rejects.toThrow("insertUsingQuery() needs at least one column");

  const typeChecks = () => {
    // @ts-expect-error not a column of orders
    orderTable.insertUsing(["email"], userTable.select("email"));
    // @ts-expect-error total is a number
    orderTable.insertUsing(["userId"], userTable.select("id"), { total: "0" });
    // @ts-expect-error the id is readonly: the database fills it
    orderTable.insertUsing(["id"], userTable.select("id"));
    // the selected columns line up with the target ones, in order and by type; where() keeps them
    orderTable.insertUsing(["userId", "total"], userTable.select("id", "id").where("role", "vip").latest());
    // @ts-expect-error email is a string, userId a number
    orderTable.insertUsing(["userId"], userTable.select("email"));
    // @ts-expect-error swapped: total takes email, a string
    orderTable.insertUsing(["userId", "total"], userTable.select("id", "email"));
    // @ts-expect-error two target columns, one selected
    orderTable.insertUsing(["userId", "total"], userTable.select("id"));
    // @ts-expect-error the query selects no columns (SELECT *)
    orderTable.insertUsing(["userId"], userTable.where("role", "vip"));
  };
  expect(typeChecks).toBeFunction();
});

test("selectQuery() and selectWithQuery() build the model's SELECT; the old names are gone", () => {
  const users = new UserTable();

  expect(users.selectQuery().where("role", "=", "admin").build().sql).toBe("SELECT * FROM users WHERE role = $1");
  expect(users.selectWithQuery().selectAll().build()[0]!.sql.replace(/\s+/g, " ").trim()).toBe("SELECT * FROM users");

  expect((users as any).fromQuery).toBeUndefined();
  expect((users as any).fromWithBuilder).toBeUndefined();
});

test("the model names the upsert builder upsertQuery(); the update-select builders are gone", () => {
  const users = new UserTable();
  expect(users.upsertQuery()).toBeDefined();
  expect((users as any).upsetQuery).toBeUndefined();
  expect((users as any).insertSelectQuery).toBeUndefined();
  expect((users as any).updateSelectQuery).toBeUndefined();
  expect((users as any).findWhere).toBeUndefined();
  expect((users as any).getAll).toBeUndefined();
});

test("whereJsonContains() and whereJsonEquals() start a query from the model", async () => {
  const users = new UserTable().reply([{ id: 1, first_name: "Ann" }], [{ id: 2 }], [{ id: 3 }]);

  expect(await users.whereJsonContains("settings", { theme: "dark" }).execute() as unknown).toEqual([{ id: 1, firstName: "Ann" }]);
  expect(users.seen[0]).toEqual({ sql: "SELECT * FROM users WHERE settings @> $1::jsonb", params: ['{"theme":"dark"}'] });

  await users.whereJsonEquals("settings", ["notifications", "email"], "weekly").where("role", "admin").first();
  expect(users.seen[1]).toEqual({
    sql: "SELECT * FROM users WHERE role = $4 AND settings -> $1::text ->> $2::text = $3 LIMIT 1",
    params: ["notifications", "email", "weekly", "admin"],
  });

  // chain like any query: other conditions, ordering, count()
  await users.whereJsonContains("settings", { beta: true }).whereNull("deletedAt").latest().execute();
  expect(users.seen[2]!.sql).toBe("SELECT * FROM users WHERE deleted_at IS NULL AND settings @> $1::jsonb ORDER BY created_at DESC");

  const typeChecks = () => {
    // @ts-expect-error not a column of users
    users.whereJsonContains("meta", { a: 1 });
    // @ts-expect-error the path is a list of keys
    users.whereJsonEquals("settings", "notifications", "weekly");
  };
  expect(typeChecks).toBeFunction();
});

test("get() runs a model query or a join like execute()", async () => {
  const users = new UserTable().reply([{ id: 1, first_name: "Ann" }], [{ id: 1, first_name: "Ann" }]);
  expect(await users.where("role", "admin").get() as unknown).toEqual([{ id: 1, firstName: "Ann" }]);
  expect(await users.where("role", "admin").execute() as unknown).toEqual([{ id: 1, firstName: "Ann" }]);
  expect(users.seen[0]).toEqual(users.seen[1]);

  const orders = new OrderTable().reply([{ id: 7, user_id: 1, email: "a@b.c" }]);
  const rows = await orders.join(UserTable, "userId", "id").select("orders.id", "users.email").get();
  expect(rows as unknown).toEqual([{ id: 7, userId: 1, email: "a@b.c" }]);
  expect(orders.seen[0]!.sql).toBe("SELECT orders.id, users.email FROM orders INNER JOIN users ON orders.user_id = users.id");
});
