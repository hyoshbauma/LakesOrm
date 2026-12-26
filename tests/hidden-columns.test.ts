import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { BaseModel } from "../src/database/lakes/models/model";
import { DB } from "../src/database/lakes/models/table";
import { LakesPool } from "../src/database/lakes/tools/lakes-pool";

process.env.DB_DRIVER = "pgsql";

interface User { readonly id?: number; email: string; password?: string; rememberToken?: string; teamId?: number }
interface Order { readonly id?: number; userId?: number; total: number; secret?: string }
interface Team { readonly id?: number; name: string; password?: string }

class UserTable extends BaseModel<User> {
  protected override hidden: (keyof User & string)[] = ["password", "rememberToken"];
  constructor() { super("users"); }
  orders() { return this.hasMany(OrderTable, "userId"); }
}

class OrderTable extends BaseModel<Order> {
  protected override hidden: (keyof Order & string)[] = ["secret", "userId"];
  constructor() { super("orders"); }
}

// only a model of the table: what a join by table name ('team') finds
class TeamTable extends BaseModel<Team> {
  protected override hidden: (keyof Team & string)[] = ["password"];
  constructor() { super("teams"); }
}

const sql = (text: string) => text.replace(/\s+/g, " ").trim();

// every query of every builder goes to this pool: it records the SQL and answers with the next canned rows
const URL = "postgres://hidden-test@localhost/hidden";
const seen: string[] = [];
let replies: unknown[][] = [];
const previousUrl = process.env.DATABASE_URL;

beforeAll(() => {
  process.env.DATABASE_URL = URL;
  LakesPool.set(URL, {
    query: async (text: string) => { seen.push(sql(text)); const rows = replies.shift() ?? []; return { rows, rowCount: rows.length }; },
  } as any);
});
afterAll(() => {
  LakesPool.delete(URL);
  process.env.DATABASE_URL = previousUrl;
});
beforeEach(() => { seen.length = 0; replies = []; });

const reply = (...rows: unknown[][]) => { replies.push(...rows); };

test("a select leaves the hidden columns out of the rows", async () => {
  reply([{ id: 1, email: "a@b.c", password: "hash", remember_token: "t" }]);

  expect(await new UserTable().where("id", 1).get()).toEqual([{ id: 1, email: "a@b.c" }]);
});

test("model shortcuts (find, all, first) leave them out too", async () => {
  reply([{ id: 1, email: "a@b.c", password: "hash" }], [{ id: 2, email: "d@e.f", password: "hash" }]);

  expect(await new UserTable().find(1)).toEqual({ id: 1, email: "a@b.c" });
  expect(await new UserTable().all()).toEqual([{ id: 2, email: "d@e.f" }]);
});

test("a hidden column asked by name in select() stays out", async () => {
  reply([{ email: "a@b.c", password: "hash" }]);

  expect(await new UserTable().selectQuery().select("email", "password").get()).toEqual([{ email: "a@b.c" }]);
});

test("makeVisible() puts a hidden column back, for that query only", async () => {
  reply([{ id: 1, password: "hash", remember_token: "t" }], [{ id: 1, password: "hash" }]);

  expect(await new UserTable().where("id", 1).makeVisible("password").first()).toEqual({ id: 1, password: "hash" });
  expect(await new UserTable().where("id", 1).first()).toEqual({ id: 1 });
});

test("an alias of a hidden column is left out, unless the column is made visible", async () => {
  reply([{ id: 1, pw: "hash" }], [{ id: 1, pw: "hash" }], [{ newest: "hash" }]);

  expect(await new UserTable().selectQuery().select("id", "users.password as pw").get()).toEqual([{ id: 1 }]);
  expect(await new UserTable().selectQuery().select("id", "users.password as pw").makeVisible("password").get()).toEqual([{ id: 1, pw: "hash" }]);
  expect(await new UserTable().selectQuery().selectMax("password", "newest").get()).toEqual([{}]);
});

test("pluck() of a hidden column says how to read it", async () => {
  await expect(new UserTable().selectQuery().pluck("password")).rejects.toThrow("makeVisible('password')");

  reply([{ password: "hash" }]);
  expect(await new UserTable().selectQuery().makeVisible("password").pluck("password")).toEqual(["hash"]);
});

test("a join leaves out the hidden columns of both models", async () => {
  reply([{ id: 10, email: "a@b.c", password: "hash", total: 5, secret: "s", user_id: 1 }]);

  const rows = await new OrderTable().join(UserTable, "userId", "id").get();

  expect(rows).toEqual([{ id: 10, email: "a@b.c", total: 5 }]);
});

test("a join by table name leaves out the hidden columns of that table's model", async () => {
  new TeamTable();
  reply([{ id: 1, email: "a@b.c", name: "Core", password: "team-hash" }]);

  const rows = await new UserTable().selectJoinQuery<{ team: Team }>().leftJoin("team", "teamId", "id").get();

  expect(rows).toEqual([{ id: 1, email: "a@b.c", name: "Core" }]);
});

test("a column selected from a table that does not hide it stays, even if a joined table hides that name", async () => {
  reply([{ id: 10, secret: "kept" }]);

  // orders hides secret, but this secret is users.email under an alias
  const rows = await new OrderTable().join(UserTable, "userId", "id").select("orders.id", "users.email as secret" as any).get();

  expect(rows).toEqual([{ id: 10, secret: "kept" }]);
});

test("relations match on hidden keys, then leave them out of parents and related rows", async () => {
  reply(
    [{ id: 1, email: "a@b.c", password: "hash" }, { id: 2, email: "d@e.f", password: "hash" }],
    [{ id: 10, user_id: 1, total: 5, secret: "s" }, { id: 11, user_id: 2, total: 7, secret: "s" }],
  );

  const rows = await new UserTable().withOnly(new UserTable().orders()).get();

  expect(rows).toEqual([
    { id: 1, email: "a@b.c", orders: [{ id: 10, total: 5 }] },
    { id: 2, email: "d@e.f", orders: [{ id: 11, total: 7 }] },
  ]);
});

test("a hidden key of the parent is used for the relation and then removed", async () => {
  // its own table: the hidden columns of a model class are registered under its table, for joins by table name
  class HiddenIdUsers extends BaseModel<User> {
    protected override hidden: (keyof User & string)[] = ["id", "password"];
    constructor() { super("members"); }
    orders() { return this.hasMany(OrderTable, "userId"); }
  }
  reply([{ id: 1, email: "a@b.c" }], [{ id: 10, user_id: 1, total: 5 }]);

  const users = new HiddenIdUsers();
  const rows = await users.withOnly(users.orders()).get();

  expect(rows).toEqual([{ email: "a@b.c", orders: [{ id: 10, total: 5 }] }]);
});

test("rows returned by writes leave the hidden columns out", async () => {
  reply([{ id: 1, email: "a@b.c", password: "hash" }], [{ id: 1, email: "x@y.z", password: "hash" }]);

  expect(await new UserTable().create({ email: "a@b.c", password: "hash" })).toEqual({ id: 1, email: "a@b.c" } as any);
  expect(await new UserTable().update(1, { email: "x@y.z" })).toEqual({ id: 1, email: "x@y.z" } as any);
});

test("DB.table() takes hidden columns as an option", async () => {
  reply([{ id: 1, email: "a@b.c", password: "hash" }]);

  expect(await DB.table<User>("users", { hidden: ["password"] }).where("id", 1).get()).toEqual([{ id: 1, email: "a@b.c" }]);
});

test("a key with a hidden column's name inside a JSON value stays", async () => {
  reply([{ id: 1, settings: { password: "not a column" }, password: "hash" }]);

  expect(await new UserTable().where("id", 1).get()).toEqual([{ id: 1, settings: { password: "not a column" } }] as any);
});
