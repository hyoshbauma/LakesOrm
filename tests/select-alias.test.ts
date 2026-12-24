import { beforeEach, expect, test } from "bun:test";
import { QueryBuilder } from "../src/database/lakes/builder/query-builder";
import { BaseModel } from "../src/database/lakes/models/model";
import { LakesCrypto } from "../src/database/lakes/tools/lakes-crypto";
import type { ColumnNames } from "../src/database/lakes/types/type-db";

process.env.DB_DRIVER = "pgsql";
// other test files change APP_KEY: set it before every test
const KEY = Buffer.alloc(32, 7).toString("base64");
beforeEach(() => { process.env.APP_KEY = KEY; });

interface User { readonly id?: number; email: string; phone?: string; createdAt?: Date }
interface Order { readonly id?: number; userId: number; price: number; status: string; createdAt?: Date }

class UserTable extends BaseModel<User> {
  protected override encryptedColumns: ColumnNames<User>[] = ["phone"];
  constructor() { super("users"); }
}

class OrderTable extends BaseModel<Order> {
  constructor() { super("orders"); }
}

// collapse runs of whitespace so the assertions do not depend on spacing
const sql = (text: string) => text.replace(/\s+/g, " ").trim();

// replace the driver so the SQL is captured instead of sent to Postgres
function capture(builder: unknown, rows: unknown[] = []) {
  const seen: { sql: string; params: unknown[] }[] = [];
  (builder as any).lakesOrm = {
    driver: "pgsql",
    db: { query: async (text: string, params: unknown[]) => { seen.push({ sql: sql(text), params }); return { rows }; } },
  };
  return seen;
}

// --- column aliases -----------------------------------------------------------------------------

test("select() gives a column an alias: AS in the SQL, the alias in camelCase in the rows", async () => {
  const query = new OrderTable().selectJoinQuery()
    .join(new UserTable(), "userId", "id")
    .select("orders.id", "users.id as buyerId", "users.email as contact");
  const seen = capture(query, [{ id: 1, buyer_id: 7, contact: "a@b.c" }]);

  const rows = await query.get();

  expect(seen[0]!.sql).toBe(
    "SELECT orders.id, users.id AS buyer_id, users.email AS contact FROM orders INNER JOIN users ON orders.user_id = users.id",
  );
  expect(rows).toEqual([{ id: 1, buyerId: 7, contact: "a@b.c" }] as typeof rows);

  // the rows' type has the aliases, with the type of the column each one reads
  const buyer: number = rows[0]!.buyerId;
  const contact: string = rows[0]!.contact;
  expect([buyer, contact]).toEqual([7, "a@b.c"]);
});

test("the model's select() takes aliases too, and AS may be written in capitals", () => {
  const built = new UserTable().select("email as contact", "createdAt AS joinedAt").build();
  expect(sql(built.sql)).toBe("SELECT email AS contact, created_at AS joined_at FROM users");
});

test("an alias of an encrypted column is decrypted like the column", async () => {
  const encrypted = LakesCrypto.encryptColumn("555-0100");
  const query = new UserTable().select("email", "phone as mobile");
  capture(query, [{ email: "a@b.c", mobile: encrypted }]);

  expect(await query.first()).toEqual({ email: "a@b.c", mobile: "555-0100" } as any);
});

test("a bad alias, an alias of *, and an alias named like an encrypted column are refused", () => {
  expect(() => new UserTable().select("email as contact; DROP TABLE users" as any)).toThrow("LakesORM:");
  expect(() => new UserTable().select("email as 1st" as any)).toThrow("'1st' is not a valid alias");
  expect(() => new QueryBuilder<User>("users").select("users.* as everything" as any)).toThrow("* cannot have an alias");
  expect(() => new UserTable().select("email as phone")).toThrow("the alias 'phone' is the name of an encrypted column of users");
});

// --- aggregates ---------------------------------------------------------------------------------

test("selectCount, selectSum and the others with groupBy(): numbers back from the text pg sends", async () => {
  const query = new OrderTable().select("userId")
    .selectCount("orders")
    .selectSum("price", "revenue")
    .selectAvg("price", "averagePrice")
    .selectMin("price", "cheapest")
    .selectMax("createdAt", "lastOrder")
    .where("status", "paid")
    .groupBy("userId")
    .orderBy("revenue", "DESC")
    .limit(10);
  const last = new Date("2026-12-01T00:00:00Z");
  const seen = capture(query, [{ user_id: 7, orders: "3", revenue: "250.50", average_price: "83.5000", cheapest: 20, last_order: last }]);

  const rows = await query.execute();

  expect(seen[0]).toEqual({
    sql: "SELECT user_id, COUNT(*) AS orders, SUM(price) AS revenue, AVG(price) AS average_price, MIN(price) AS cheapest, MAX(created_at) AS last_order"
      + " FROM orders WHERE status = $1 GROUP BY user_id ORDER BY revenue DESC LIMIT 10",
    params: ["paid"],
  });
  expect(rows).toEqual([{ userId: 7, orders: 3, revenue: 250.5, averagePrice: 83.5, cheapest: 20, lastOrder: last }] as typeof rows);

  // typed: COUNT is a number, SUM/AVG a number or null, MIN/MAX the column's type or null
  const orders: number = rows[0]!.orders;
  const revenue: number | null = rows[0]!.revenue;
  const lastOrder: Date | null = rows[0]!.lastOrder;
  expect([orders, revenue, lastOrder]).toEqual([3, 250.5, last]);
});

test("selectCount(column, alias) counts a column; a sum of no rows stays null", async () => {
  const query = new OrderTable().query().selectCount("orders.id", "total").selectSum("price", "revenue");
  const seen = capture(query, [{ total: "0", revenue: null }]);

  expect(await query.first()).toEqual({ total: 0, revenue: null } as any);
  expect(seen[0]!.sql).toBe("SELECT COUNT(orders.id) AS total, SUM(price) AS revenue FROM orders LIMIT 1");
});

test("count() of a grouped query is the number of groups", async () => {
  const query = new OrderTable().query().where("status", "paid").groupBy("userId");
  const seen = capture(query, [{ count: "4" }]);

  expect(await query.count()).toBe(4);
  expect(seen[0]).toEqual({
    sql: "SELECT COUNT(*) FROM (SELECT 1 FROM orders WHERE status = $1 GROUP BY user_id) AS lakes_groups",
    params: ["paid"],
  });
});

test("an aggregate other than COUNT refuses an encrypted column, and a bad alias", () => {
  const users = new UserTable();
  expect(() => users.query().selectMax("phone", "last")).toThrow("selectMax('phone') cannot run on an encrypted column");
  expect(users.query().selectCount("phone", "phones").build().sql).toBe("SELECT COUNT(phone) AS phones FROM users");
  expect(() => users.query().selectSum("id", "a-b")).toThrow("'a-b' is not a valid alias");
  expect(() => users.query().groupBy("email; --" as any)).toThrow("is not a valid column name");
});

// --- types only (checked by tsc, never run) ------------------------------------------------------

export function typeChecks(users: UserTable, orders: OrderTable) {
  // @ts-expect-error an alias reads a column of the table
  users.select("nope as x");
  // @ts-expect-error orderBy() takes a column, or an alias the query has
  orders.query().selectSum("price", "revenue").orderBy("profit");
  // @ts-expect-error selectSum() takes a column of the table
  orders.query().selectSum("nope", "x");
}
