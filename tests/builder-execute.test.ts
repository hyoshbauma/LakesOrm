import { expect, test } from "bun:test";
import {
  CreateBuilder, DeleteQueryBuilder, InsertBuilder, InsertUsingBuilder, UpdateBuilder, UpsertQueryBuilder,
} from "../src/database/lakes/builder/query-mutations";
import { AlterTableBuilder, CreateTableBuilder, DeleteTableBuilder } from "../src/database/lakes/builder/query-schema";
import { QueryBuilder } from "../src/database/lakes/builder/query-builder";
import { QueryWithBuilder } from "../src/database/lakes/builder/query-relationship";

process.env.DB_DRIVER = "pgsql";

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
  ["DeleteTableBuilder", () => new DeleteTableBuilder("users"), { id: 1, first_name: "Ann" }],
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
  expect(new DeleteTableBuilder("users").build()).toEqual({ sql: "DROP TABLE IF EXISTS users CASCADE", params: [] });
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
  const { MigrationTemplate } = await import("../src/database/lakes/templates/migration.template");
  const { ToolLakesService } = await import("../src/database/lakes/tools/tools.service");

  const written: string[] = [];
  const write = spyOn(Bun, "write").mockImplementation((async (_path: unknown, content: unknown) => {
    written.push(String(content));
    return 0;
  }) as any);
  const log = spyOn(console, "log").mockImplementation(() => {});

  try {
    await new MigrationTemplate(new ToolLakesService())
      .createFile({ name: "user", class: "User", migration: "2026_12_22_100000" });
  } finally {
    write.mockRestore();
    log.mockRestore();
  }

  expect(written).toHaveLength(1);
  expect(written[0]).toContain(".addColumn('updatedAt', 'TIMESTAMP WITH TIME ZONE', {defaultFn: 'NOW()'})\n      .execute();");
  expect(written[0]).toContain("return new UserTable().dropTable().execute();");
  // foreignKey.table is checked against the project's schema.ts
  expect(written[0]).toContain('import type { DatabaseSchema } from "../interfaces/schema";');
  expect(written[0]).toContain("return new UserTable().createTable<DatabaseSchema>()");
  expect(written[0]).not.toContain(".save()");
});

test("an alter migration uses alterTable() in up() and down(), and table -d deletes it", async () => {
  const { spyOn } = await import("bun:test");
  const { MigrationTemplate } = await import("../src/database/lakes/templates/migration.template");
  const { ToolLakesService } = await import("../src/database/lakes/tools/tools.service");

  const written: [string, string][] = [];
  const deleted: string[] = [];
  const write = spyOn(Bun, "write").mockImplementation((async (path: unknown, content: unknown) => {
    written.push([String(path), String(content)]);
    return 0;
  }) as any);
  const file = spyOn(Bun, "file").mockImplementation(((path: string) => ({
    exists: async () => true,
    delete: async () => { deleted.push(path); },
  })) as any);
  const log = spyOn(console, "log").mockImplementation(() => {});

  const table = { name: "commande", class: "Commande", migration: "2026_12_26_100000", alterations: ["2026_12_26_110000"] };
  try {
    const template = new MigrationTemplate(new ToolLakesService());
    expect(await template.createAlterFile(table, "2026_12_26_110000")).toBe("2026_12_26_110000_alter_commande");
    await template.deleteFile(table);
  } finally {
    write.mockRestore();
    file.mockRestore();
    log.mockRestore();
  }

  expect(written).toHaveLength(1);
  const [path, content] = written[0]!;
  expect(path.endsWith("/migration/2026_12_26_110000_alter_commande.ts")).toBe(true);
  expect(content).toContain('import { CommandeTable, type Commande } from "../tables/commande";');
  expect(content).toContain('import type { DatabaseSchema } from "../interfaces/schema";');
  expect(content).toContain("protected name: string  = 'alter_commandes_20261226110000';");
  expect(content).toContain("protected timestamp : number = 20261226110000;");
  expect(content.match(/return new CommandeTable\(\)\.alterTable<DatabaseSchema>\(\)/g)).toHaveLength(2);
  expect(content).not.toContain("createTable()");

  expect(deleted.map((p) => p.split("/").pop())).toEqual([
    "2026_12_26_110000_alter_commande.ts",
    "2026_12_26_100000_create_commande.ts",
  ]);
});

test("a two-word table's files are in kebab-case and its SQL table in snake_case: order-item.ts, order_items", async () => {
  const { spyOn } = await import("bun:test");
  const { MigrationTemplate } = await import("../src/database/lakes/templates/migration.template");
  const { TableTemplate } = await import("../src/database/lakes/templates/table.template");
  const { ToolLakesService } = await import("../src/database/lakes/tools/tools.service");

  const written: [string, string][] = [];
  const deleted: string[] = [];
  const write = spyOn(Bun, "write").mockImplementation((async (path: unknown, content: unknown) => {
    written.push([String(path).split("/").pop()!, String(content)]);
    return 0;
  }) as any);
  const file = spyOn(Bun, "file").mockImplementation(((path: string) => ({
    exists: async () => true,
    delete: async () => { deleted.push(path.split("/").pop()!); },
  })) as any);
  const log = spyOn(console, "log").mockImplementation(() => {});

  const table = { name: "orderItem", class: "OrderItem", migration: "2026_12_29_100000", alterations: ["2026_12_29_110000"] };
  try {
    const migrations = new MigrationTemplate(new ToolLakesService());
    await new TableTemplate().createFile(table);
    await migrations.createFile(table);
    await migrations.createAlterFile(table, "2026_12_29_110000");
    await new TableTemplate().deleteFile(table);
    await migrations.deleteFile(table);
  } finally {
    write.mockRestore();
    file.mockRestore();
    log.mockRestore();
  }

  const [model, create, alter] = written;
  expect(model![0]).toBe("order-item.ts");
  expect(model![1]).toContain("protected override tableName = 'order_items';");
  expect(model![1]).toContain("export class OrderItemTable extends BaseModel<OrderItem>");
  expect(create![0]).toBe("2026_12_29_100000_create_order-item.ts");
  expect(create![1]).toContain('import { OrderItemTable, type OrderItem } from "../tables/order-item";');
  expect(create![1]).toContain("protected name: string  = 'order_items';");
  expect(alter![0]).toBe("2026_12_29_110000_alter_order-item.ts");
  expect(alter![1]).toContain('from "../tables/order-item";');
  expect(alter![1]).toContain("protected name: string  = 'alter_order_items_20261229110000';");
  expect(deleted).toEqual(["order-item.ts", "2026_12_29_110000_alter_order-item.ts", "2026_12_29_100000_create_order-item.ts"]);
});
