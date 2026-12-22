import { expect, test } from "bun:test";
import {
  CreateBuilder, DeleteQueryBuilder, InsertBuilder, InsertUsingBuilder, UpdateBuilder, UpsertQueryBuilder,
} from "../src/database/lakes/builder/query-mutations";
import { AlterTableBuilder, CreateTableBuilder, DeleteTableBuilder } from "../src/database/lakes/builder/query-structure";
import { QueryBuilder } from "../src/database/lakes/builder/query-builder";
import { QueryWithBuilder } from "../src/database/lakes/builder/query-relationship";

process.env.DB_CONNECTION = "pgsql";

interface User { readonly id?: number; firstName: string; lastName?: string; role?: string }

const sql = (text: string) => text.replace(/\s+/g, " ").trim();

// replaces the driver: records what is sent and answers with these rows
function capture<B>(builder: B, rows: unknown[] = [{ id: 1, first_name: "Ann" }]): B & { seen: { sql: string; params: unknown[] }[] } {
  const seen: { sql: string; params: unknown[] }[] = [];
  (builder as any).lakesOrm = {
    driver: "pgsql",
    db: { query: async (text: string, params: unknown[]) => { seen.push({ sql: sql(text), params }); return { rows, rowCount: rows.length }; } },
  };
  return Object.assign(builder as object, { seen }) as B & { seen: typeof seen };
}

// every builder: execute() sends exactly what build() returns, and save() does the same as execute()
const builders: [string, () => any, unknown][] = [
  ["CreateBuilder", () => new CreateBuilder<User>("users", []).values({ firstName: "Ann" }), { id: 1, firstName: "Ann" }],
  ["InsertBuilder", () => new InsertBuilder<User>("users", []).values([{ firstName: "Ann" }]), [{ id: 1, firstName: "Ann" }]],
  ["UpdateBuilder", () => new UpdateBuilder<User>("users", []).set("role", "admin").where("id", "=", 1), [{ id: 1, firstName: "Ann" }]],
  ["UpsertQueryBuilder", () => new UpsertQueryBuilder<User>("users", []).values([{ firstName: "Ann" }]).conflictOn("firstName"), [{ id: 1, firstName: "Ann" }]],
  ["DeleteQueryBuilder", () => new DeleteQueryBuilder<User>("users").where("id", "=", 1), 1],
  ["CreateTableBuilder", () => new CreateTableBuilder<User>("users").addColumn("id", "SERIAL", { primaryKey: true }), { id: 1, first_name: "Ann" }],
  ["AlterTableBuilder", () => new AlterTableBuilder<User>("users").addColumn("role", "TEXT"), { id: 1, first_name: "Ann" }],
  ["DeleteTableBuilder", () => new DeleteTableBuilder<User>("users"), { id: 1, first_name: "Ann" }],
];

for (const [name, make, expected] of builders) {
  test(`${name}: execute() runs what build() returns`, async () => {
    const built = make().build();

    const viaExecute = capture(make());
    expect(await viaExecute.execute()).toEqual(expected);
    expect(viaExecute.seen).toEqual([{ sql: sql(built.sql), params: built.params }]);

    expect(typeof (make() as any).save).toBe("undefined");
  });
}

test("InsertUsingBuilder: columns() and from() are set fluently, then build() or execute()", async () => {
  const source = new QueryBuilder<User>("users").select("id").where("role", "=", "vip");
  const built = new InsertUsingBuilder<User>("orders", []).columns(["firstName"]).from(source).build();
  expect(built.sql).toBe("INSERT INTO orders (first_name) SELECT id FROM users WHERE role = $1 RETURNING *");

  const viaExecute = capture(new InsertUsingBuilder<User>("orders", []).columns(["firstName"]).from(source));
  expect(await viaExecute.execute()).toEqual([{ id: 1, firstName: "Ann" }]);
  expect(viaExecute.seen).toEqual([{ sql: sql(built.sql), params: built.params }]);
  expect(typeof (viaExecute as any).save).toBe("undefined");
});

test("a SELECT builder runs with execute() or get(): the camelCase rows; find() is gone", async () => {
  const query = capture(new QueryBuilder<User>("users").where("role", "=", "admin"), [{ id: 1, first_name: "Ann" }]);

  expect(await query.execute()).toEqual([{ id: 1, firstName: "Ann" }]);
  expect(query.seen).toEqual([{ sql: "SELECT * FROM users WHERE role = $1", params: ["admin"] }]);
  expect(await query.get()).toEqual([{ id: 1, firstName: "Ann" }]);
  expect(query.seen[1]).toEqual(query.seen[0]);
  expect((query as any).find).toBeUndefined();
});

test("first() returns the first row of execute(), or null", async () => {
  const one = capture(new QueryBuilder<User>("users").where("role", "=", "admin"), [{ id: 1, first_name: "Ann" }]);
  expect(await one.first()).toEqual({ id: 1, firstName: "Ann" });
  expect(one.seen[0]!.sql).toBe("SELECT * FROM users WHERE role = $1 LIMIT 1");

  const none = capture(new QueryBuilder<User>("users"), []);
  expect(await none.first()).toBeNull();
});

test("the relationship builder runs with execute() or get()", async () => {
  const query = capture(new QueryWithBuilder<User>("users").selectAll(), [{ id: 1, first_name: "Ann" }]);

  expect(await query.execute()).toEqual([{ id: 1, firstName: "Ann" }]);
  expect(await query.get()).toEqual([{ id: 1, firstName: "Ann" }]);
  expect(query.seen).toEqual([{ sql: "SELECT * FROM users", params: [] }, { sql: "SELECT * FROM users", params: [] }]);
});

test("DeleteTableBuilder has a build() like every other builder", () => {
  expect(new DeleteTableBuilder<User>("users").build()).toEqual({ sql: "DROP TABLE IF EXISTS users CASCADE", params: [] });
});

test("a multi-row insert keeps the columns that only later rows set", () => {
  const built = new InsertBuilder<User>("users", []).values([
    { firstName: "Ann" },
    { firstName: "Bob", role: "admin" },
    { firstName: "Cy", lastName: "Doe", role: undefined },
  ]).build();

  expect(sql(built.sql)).toBe(
    "INSERT INTO users (first_name, role, last_name) VALUES ($1, DEFAULT, DEFAULT), ($2, $3, DEFAULT), ($4, DEFAULT, $5) RETURNING *",
  );
  expect(built.params).toEqual(["Ann", "Bob", "admin", "Cy", "Doe"]);
});

test("a multi-row upsert keeps the columns that only later rows set", () => {
  const built = new UpsertQueryBuilder<User>("users", []).values([
    { firstName: "Ann" },
    { firstName: "Bob", role: "admin" },
  ]).conflictOn("firstName").build();

  expect(sql(built.sql)).toBe(
    "INSERT INTO users (first_name, role) VALUES ($1, DEFAULT), ($2, $3) ON CONFLICT (first_name) " +
    "DO UPDATE SET first_name = EXCLUDED.first_name, role = EXCLUDED.role, updated_at = NOW() RETURNING *",
  );
  expect(built.params).toEqual(["Ann", "Bob", "admin"]);
});

test("a generated migration runs its builders with execute()", async () => {
  const { spyOn } = await import("bun:test");
  const { MigrationTemplateService } = await import("../src/database/lakes/templates/migration.template");
  const { ToolLakesService } = await import("../src/database/lakes/tools/tools.service");

  const written: string[] = [];
  const write = spyOn(Bun, "write").mockImplementation((async (_path: unknown, content: unknown) => {
    written.push(String(content));
    return 0;
  }) as any);
  const log = spyOn(console, "log").mockImplementation(() => {});

  try {
    await new MigrationTemplateService(new ToolLakesService())
      .createFile({ name: "user", class: "User", migration: "2026_12_22_100000" });
  } finally {
    write.mockRestore();
    log.mockRestore();
  }

  expect(written).toHaveLength(1);
  expect(written[0]).toContain(".addColumn('updatedAt', 'TIMESTAMP WITH TIME ZONE', {defaultFn: 'NOW()'})\n      .execute();");
  expect(written[0]).toContain("return new UserTable().dropTable().execute();");
  expect(written[0]).not.toContain(".save()");
});
