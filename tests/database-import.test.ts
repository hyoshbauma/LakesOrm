import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lakesOrmCtl } from "../src/database/ctl";
import { ImportTemplate } from "../src/database/lakes/templates/import.template";
import { ToolLakesService } from "../src/database/lakes/tools/tools.service";
import { LakesIntrospector } from "../src/database/lakes/tools/lakes-introspector";
import { MigrationCtl } from "../src/database/lakes/ctl/migration";
import { sqlType } from "../src/database/lakes/builder/query-schema";
import type { DbColumn, DbConstraint, DbSchema, DbTable } from "../src/database/lakes/interfaces/introspection";

process.env.DB_DRIVER = "pgsql";

const sql = (text: string) => text.replace(/\s+/g, " ").trim();

const col = (name: string, type: string, typeName: string, extra: Partial<DbColumn> = {}): DbColumn => ({
  name, type, typeName, typeKind: "b", elementType: null, elementKind: null,
  nullable: true, defaultValue: null, identity: "", generated: "", ...extra,
});
const id = (table: string) => col("id", "integer", "int4", { nullable: false, defaultValue: `nextval('${table}_id_seq'::regclass)` });
const pk = (table: string, columns = ["id"]): DbConstraint => ({
  name: `${table}_pkey`, kind: "p", columns, foreignTable: null, foreignSchema: null, foreignColumns: [], onDelete: null, onUpdate: null,
  definition: `PRIMARY KEY (${columns.join(", ")})`,
});
const fk = (name: string, column: string, table: string, onDelete = "a"): DbConstraint => ({
  name, kind: "f", columns: [column], foreignTable: table, foreignSchema: "public", foreignColumns: ["id"], onDelete, onUpdate: "a",
  definition: `FOREIGN KEY (${column}) REFERENCES ${table}(id)`,
});
const table = (name: string, columns: DbColumn[], constraints: DbConstraint[] = [], indexes: DbTable["indexes"] = []): DbTable =>
  ({ name, columns, constraints, indexes });

// a shop: users (enum, unique, default), orders -> users, order_items (composite key), person (no s),
// two tables that reference each other, and LakesORM's own table
const schema: DbSchema = {
  enums: [{ name: "user_status", labels: ["active", "it's off"] }],
  tables: [
    table("order_items", [
      col("order_id", "integer", "int4", { nullable: false }),
      col("product_name", "character varying(100)", "varchar", { nullable: false }),
      col("quantity", "integer", "int4", { nullable: false, defaultValue: "1" }),
      col("line_total", "numeric", "numeric", { generated: "s", defaultValue: "((quantity)::numeric * 2)" }),
    ], [pk("order_items", ["order_id", "product_name"]), fk("order_items_order_id_fkey", "order_id", "orders", "c")]),
    table("orders", [
      id("orders"),
      col("user_id", "integer", "int4", { nullable: false }),
      col("total", "numeric(10,2)", "numeric"),
      col("person_id", "integer", "int4"),
      col("tags", "text[]", "_text", { elementType: "text", elementKind: "b" }),
    ], [pk("orders"), fk("orders_user_id_fkey", "user_id", "users", "c"), fk("orders_person_id_fkey", "person_id", "person")],
      [{ name: "orders_total_idx", columns: ["total"], plain: true, definition: "CREATE INDEX orders_total_idx ON public.orders USING btree (total)" },
       { name: "orders_lower_idx", columns: [], plain: false, definition: "CREATE INDEX orders_lower_idx ON public.orders USING btree (lower((user_id)::text))" }]),
    table("person", [
      col("code", "character varying(20)", "varchar", { nullable: false }),
      col("id", "integer", "int4", { nullable: false }),
    ], [pk("person", ["code"]), { ...pk("person"), name: "person_id_key", kind: "u", definition: "UNIQUE (id)" }]),
    table("schema_migrations", [id("schema_migrations")], [pk("schema_migrations")]),
    table("teams", [id("teams"), col("captain_id", "integer", "int4")], [pk("teams"), fk("teams_captain_id_fkey", "captain_id", "players")]),
    table("players", [id("players"), col("team_id", "integer", "int4")], [pk("players"), fk("players_team_id_fkey", "team_id", "teams")]),
    table("users", [
      id("users"),
      col("email", "character varying(255)", "varchar", { nullable: false }),
      col("status", "user_status", "user_status", { typeKind: "e", nullable: false, defaultValue: "'active'::user_status" }),
      col("score", "bigint", "int8"),
      col("created_at", "timestamp with time zone", "timestamptz", { defaultValue: "now()" }),
      col("updated_at", "timestamp with time zone", "timestamptz", { defaultValue: "now()" }),
    ], [pk("users"), { ...pk("users", ["email"]), name: "users_email_key", kind: "u", definition: "UNIQUE (email)" },
        { ...pk("users", ["score"]), name: "users_score_check", kind: "c", definition: "CHECK ((score >= 0))" }]),
  ],
};

const template = () => new ImportTemplate(new ToolLakesService());
const now = new Date(2026, 11, 27, 10, 0, 0);
const planOf = (s: DbSchema = schema, existing: any[] = [], options: any = {}) => template().plan(s, existing, { now, ...options });
const entry = (plan: ReturnType<typeof planOf>, name: string) => plan.tables.find((t) => t.table.name === name)!;

test("tables are named as table -c names them and ordered after the tables their foreign keys reference", () => {
  const plan = planOf();
  const order = plan.tables.map((t) => t.table.name);

  expect(order.indexOf("users")).toBeLessThan(order.indexOf("orders"));
  expect(order.indexOf("person")).toBeLessThan(order.indexOf("orders"));
  expect(order.indexOf("orders")).toBeLessThan(order.indexOf("order_items"));
  expect(entry(plan, "users").schema).toMatchObject({ name: "user", class: "User" });
  expect(entry(plan, "order_items").schema).toMatchObject({ name: "orderItem", class: "OrderItem" });
  expect(entry(plan, "person").schema).toMatchObject({ name: "person", class: "Person" });
  expect(plan.skipped).toEqual([{ table: "schema_migrations", reason: "LakesORM's migration table" }]);

  // one migration time each, one second apart, all before now
  const times = plan.tables.map((t) => t.schema.migration);
  expect(new Set(times).size).toBe(times.length);
  expect([...times].sort()).toEqual(times);
  expect(times.at(-1)! < "2026_12_27_100000").toBe(true);
});

test("the migration writes columns, keys, defaults and foreign keys with createTable()", () => {
  const plan = planOf();
  const users = template().migrationContent(entry(plan, "users"));
  const orders = template().migrationContent(entry(plan, "orders"));
  const items = template().migrationContent(entry(plan, "order_items"));

  expect(users).toContain(".addColumn('id', 'SERIAL', { primaryKey: true })");
  expect(users).toContain(".addColumn('email', 'VARCHAR(255)', { nullable: false, unique: true })");
  expect(users).toContain(`.addColumn('status', sqlType("user_status"), { nullable: false, default: "'active'::user_status" })`);
  expect(users).toContain(".addColumn('createdAt', 'TIMESTAMP WITH TIME ZONE', { defaultFn: 'NOW()' })");
  expect(users).toContain(`import { AbstractMigration, DB, sqlType } from "lakesorm";`);
  // the enum is created before the table, dropped after it; the check goes in as SQL
  expect(users).toContain(`await DB.rawQuery("CREATE TYPE \\"user_status\\" AS ENUM ('active', 'it''s off')");`);
  expect(users).toContain(`await DB.rawQuery("ALTER TABLE \\"users\\" ADD CONSTRAINT \\"users_score_check\\" CHECK ((score >= 0))");`);
  expect(users).toContain(`await DB.rawQuery("DROP TYPE IF EXISTS \\"user_status\\"");`);
  expect(users).toContain("protected name: string  = 'users';");

  expect(orders).toContain(".addColumn('userId', 'INT', { nullable: false, foreignKey: { table: 'user', column: 'id', onDelete: 'CASCADE' } })");
  expect(orders).toContain(".addColumn('total', 'NUMERIC(10, 2)')");
  expect(orders).toContain(`.addColumn('tags', sqlType("text[]"))`);
  expect(orders).toContain(".addIndex('orders_total_idx', ['total'])");
  expect(orders).toContain(`await DB.rawQuery("CREATE INDEX orders_lower_idx ON public.orders USING btree (lower((user_id)::text))");`);
  // person has no s: createTable() would write REFERENCES persons, so the key goes in as SQL
  expect(orders).toContain(`ADD CONSTRAINT \\"orders_person_id_fkey\\" FOREIGN KEY (person_id) REFERENCES person(id)`);
  expect(orders).not.toContain("table: 'person'");

  expect(items).toContain(".addPrimaryKeys('orderId', 'productName')");
  expect(items).toContain(".addColumn('quantity', 'INT', { nullable: false, default: 1 })");
  expect(items).toContain("foreignKey: { table: 'order', column: 'id', onDelete: 'CASCADE' }");
  expect(items).toContain(`import { AbstractMigration, DB } from "lakesorm";`);
  expect(items).toContain("return new OrderItemTable().dropTable().execute();");
  // a generated column goes in as SQL, STORED and nullable as it was
  expect(items).not.toContain("lineTotal");
  expect(items).toContain(`await DB.rawQuery("ALTER TABLE \\"order_items\\" ADD COLUMN \\"line_total\\" numeric GENERATED ALWAYS AS (((quantity)::numeric * 2)) STORED");`);
});

test("in a foreign key cycle the key back to the first table is added by the later table's migration", () => {
  const plan = planOf();
  const first = plan.tables.find((t) => t.table.name === "players" || t.table.name === "teams")!;
  const second = first.table.name === "players" ? entry(plan, "teams") : entry(plan, "players");

  expect(first.table.name).toBe("players"); // the first by name
  expect(first.foreignKeys.size).toBe(0);
  expect(second.foreignKeys.get(second.table.name === "teams" ? "captain_id" : "team_id")).toMatchObject({ table: "player" });
  expect(second.after.join("\n")).toContain("players_team_id_fkey");
  expect(template().migrationContent(first)).not.toContain("REFERENCES");
});

test("the model has the columns' types, and the settings the table needs", () => {
  const plan = planOf();
  const users = template().tableContent(entry(plan, "users"), schema.enums);
  const person = template().tableContent(entry(plan, "person"), schema.enums);
  const orders = template().tableContent(entry(plan, "orders"), schema.enums);

  expect(users).toContain("  readonly id?: number;");
  expect(users).toContain("  email: string;");
  expect(users).toContain("  status?: 'active' | 'it\\'s off';");
  expect(users).toContain("  score?: string | null;");
  expect(users).toContain("  createdAt?: Date | null;");
  expect(users).toContain("protected override tableName = 'users';");
  expect(users).toContain("super('users');");
  expect(users).not.toContain("timestamps = false");

  // no s, a primary key that is not id, no updated_at
  expect(person).toContain("protected override tableName = 'person';");
  expect(person).toContain("protected override primaryKey: ColumnNames<Person> = 'code';");
  expect(person).toContain("protected override timestamps = false;");

  expect(orders).toContain("  tags?: string[] | null;");
  const items = template().tableContent(entry(plan, "order_items"), schema.enums);
  expect(items).toContain("  readonly lineTotal?: string | null;");
});

test("tables the project has, or whose file is there, are left out; --tables keeps the ones named", () => {
  const plan = planOf(schema, [{ name: "user", class: "User", migration: "2026_01_01_000000" }], { fileExists: new Set(["person"]) });

  expect(plan.tables.map((t) => t.table.name)).not.toContain("users");
  expect(plan.skipped).toContainEqual({ table: "users", reason: "already in the project (tables/)" });
  expect(plan.skipped).toContainEqual({ table: "person", reason: "./src/database/lakes/tables/person.ts already exists" });
  // users is in the project (table -c made it, created before): the foreign key is still written with addColumn()
  expect(entry(plan, "orders").foreignKeys.get("user_id")).toMatchObject({ table: "user" });
  // person is not imported: its foreign key goes in as SQL, with a warning
  expect(plan.warnings.some((w) => w.includes("orders_person_id_fkey"))).toBe(true);

  const only = planOf(schema, [], { tables: ["users", "orders"] });
  expect(only.tables.map((t) => t.table.name)).toEqual(["users", "orders"]);
  expect(() => planOf(schema, [], { tables: ["nope"] })).toThrow("no table named nope");
});

test("a column name that would not map back to itself is reported, a name LakesORM can't use leaves the table out", () => {
  const odd: DbSchema = {
    enums: [],
    tables: [
      table("events", [id("events"), col("startedAt", "date", "date")], [pk("events")]),
      table("logs", [id("logs"), col("my column", "text", "text")], [pk("logs")]),
      table("Mixed", [id("Mixed")], []),
    ],
  };
  const plan = planOf(odd);

  expect(plan.tables.map((t) => t.table.name)).toEqual(["events"]);
  expect(plan.warnings.some((w) => w.includes("events.startedAt") && w.includes("started_at"))).toBe(true);
  expect(plan.skipped.map((s) => s.table)).toEqual(["logs", "Mixed"]);
});

test("sqlType() takes a type name and refuses SQL", () => {
  expect(sqlType("user_status")).toBe("user_status" as any);
  expect(sqlType('"Mood"[]')).toBe('"Mood"[]' as any);
  expect(sqlType("numeric(10,2)")).toBe("numeric(10,2)" as any);
  expect(() => sqlType("int; DROP TABLE users")).toThrow("LakesORM:");
  expect(() => sqlType("int -- x")).toThrow("LakesORM:");
});

test("the introspector reads the public schema and groups the catalog rows by table", async () => {
  const introspector = new LakesIntrospector();
  const seen: unknown[][] = [];
  const answer = (text: string) => {
    if (/FROM pg_enum e WHERE/.test(text) && /t\.typtype = 'e'/.test(text)) return [{ name: "mood", labels: ["ok"] }];
    if (/pg_get_indexdef/.test(text)) return [{ table_name: "users", name: "users_x", columns: ["email"], definition: "CREATE INDEX ...", plain: true }];
    if (/pg_get_constraintdef/.test(text)) return [{ table_name: "users", name: "users_pkey", kind: "p", columns: ["id"], foreign_columns: [], definition: "PRIMARY KEY (id)" }];
    if (/format_type/.test(text)) return [
      { table_name: "users", name: "id", type: "integer", type_name: "int4", type_kind: "b", nullable: false, default_value: null, identity: "a", generated: "" },
      { table_name: "posts", name: "id", type: "integer", type_name: "int4", type_kind: "b", nullable: false, default_value: null, identity: "", generated: "" },
    ];
    return [{ name: "posts" }, { name: "users" }];
  };
  (introspector.connection as any).lakesOrm = { driver: "pgsql", db: { query: async (text: string, params: unknown[]) => { seen.push(params); return { rows: answer(text) }; } } };

  const read = await introspector.readSchema();

  expect(seen.every((params) => params[0] === "public")).toBe(true);
  expect(read.enums).toEqual([{ name: "mood", labels: ["ok"] }]);
  expect(read.tables.map((t) => t.name)).toEqual(["posts", "users"]);
  const users = read.tables[1]!;
  expect(users.columns).toEqual([expect.objectContaining({ name: "id", identity: "a", nullable: false, elementType: null })]);
  expect(users.constraints[0]).toMatchObject({ kind: "p", columns: ["id"], foreignTable: null });
  expect(users.indexes).toEqual([{ name: "users_x", columns: ["email"], plain: true, definition: "CREATE INDEX ..." }]);
  expect(read.tables[0]!.constraints).toEqual([]);
});

// ------------------------------------------------------------ recording the migrations as run

let dir = "";

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "lakes-import-"));
  await mkdir(join(dir, "migration"), { recursive: true });
  for (const name of ["users", "orders"]) {
    await writeFile(join(dir, "migration", `${name}.ts`),
      `export class Migration { name = '${name}'; timestamp = ${name === "users" ? 1 : 2}; async up() {} async down() {} }`);
  }
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

test("markExecuted records the imported migrations as run, once, without running them", async () => {
  const statements: [string, unknown[]][] = [];
  const svc = new MigrationCtl();
  (svc as any).migrationsPath = join(dir, "migration");
  (svc as any).connection.lakesOrm = {
    driver: "pgsql",
    db: { query: async (text: string, params: unknown[]) => { statements.push([text, params]); return { rows: [], rowCount: params[0] === "orders" ? 0 : 1 }; } },
  };

  // orders was recorded before: ON CONFLICT leaves it
  expect(await svc.markExecuted(["users", "orders"])).toEqual(["users"]);
  expect(statements.map(([text]) => sql(text))).toEqual([
    "INSERT INTO schema_migrations (name, timestamp, checksum) VALUES ($1, $2, $3) ON CONFLICT (name) DO NOTHING",
    "INSERT INTO schema_migrations (name, timestamp, checksum) VALUES ($1, $2, $3) ON CONFLICT (name) DO NOTHING",
  ]);
  expect(statements[0]![1]).toEqual(["users", 1, expect.stringMatching(/^[0-9a-f]{64}$/)]);

  await expect(svc.markExecuted(["missing"])).rejects.toThrow("migration missing not found");
});

test("lakes database -i [--tables] reaches importDatabase", async () => {
  const calls: unknown[] = [];
  const facade = { importDatabase: async (options: unknown) => { calls.push(options); } };
  const argv = process.argv;
  const exit = spyOn(process, "exit").mockImplementation((() => undefined) as never);
  try {
    for (const args of [["database", "-i"], ["database", "--import", "--tables", "users, orders"]]) {
      process.argv = ["bun", "lakes", ...args];
      lakesOrmCtl(facade as any);
      for (let i = 0; i < 40 && calls.length < 1; i++) await Bun.sleep(5);
    }
    for (let i = 0; i < 40 && calls.length < 2; i++) await Bun.sleep(5);
    expect(calls).toEqual([{ tables: undefined }, { tables: ["users", "orders"] }]);
    expect(exit).not.toHaveBeenCalled();
  } finally {
    process.argv = argv;
    exit.mockRestore();
  }
});

test("table keys follow the naming strategy: camelCase keys, snake_case plural SQL tables", () => {
  expect(ImportTemplate.tableKey("users")).toBe("user");
  expect(ImportTemplate.tableKey("order_items")).toBe("orderItem");
  expect(ImportTemplate.tableKey("user_login_events")).toBe("userLoginEvent");
  expect(ImportTemplate.tableKey("person")).toBe("person");
  expect(ImportTemplate.tableKey("item_2s")).toBe("item_2");
  expect(ImportTemplate.tableKey("categories")).toBe("category");
  expect(ImportTemplate.tableKey("statuses")).toBe("status");
  expect(ImportTemplate.tableKey("addresses")).toBe("address");
  expect(ImportTemplate.tableKey("houses")).toBe("house");
  // names a camelCase key can't give back, and names that aren't snake_case
  expect(ImportTemplate.tableKey("order__items")).toBeNull();
  expect(ImportTemplate.tableKey("items_")).toBeNull();
  expect(ImportTemplate.tableKey("OrderItems")).toBeNull();
});

test("an imported table with a two-word name gets a camelCase key, file and foreign keys, and keeps its SQL name", () => {
  const shop: DbSchema = {
    enums: [],
    tables: [
      table("users", [id("users")], [pk("users")]),
      table("order_items", [id("order_items"), col("user_id", "integer", "int4")], [pk("order_items"), fk("order_items_user_id_fkey", "user_id", "users")]),
      table("item_reviews", [id("item_reviews"), col("order_item_id", "integer", "int4")],
        [pk("item_reviews"), fk("item_reviews_order_item_id_fkey", "order_item_id", "order_items")]),
    ],
  };
  const template = new ImportTemplate(new ToolLakesService());
  const plan = template.plan(shop, [], { now: new Date("2026-12-29T12:00:00Z") });
  const items = entry(plan, "order_items");
  const reviews = entry(plan, "item_reviews");

  expect(items.schema).toMatchObject({ name: "orderItem", class: "OrderItem" });
  expect(reviews.schema).toMatchObject({ name: "itemReview", class: "ItemReview" });

  const model = template.tableContent(items);
  expect(model).toContain("protected override tableName = 'order_items';");
  expect(model).toContain("userId?: number | null;");

  // the foreign key to order_items is written with createTable(), by its camelCase key
  const migration = template.migrationContent(reviews, plan);
  expect(migration).toContain('import { ItemReviewTable, type ItemReview } from "../tables/item-review";');
  expect(migration).toContain(".addColumn('orderItemId', 'INT', { foreignKey: { table: 'orderItem', column: 'id' } })");
  expect(plan.tables.flatMap((t) => t.after)).toEqual([]);
});

test("an imported table's files are named in kebab-case: tables/order-item.ts and <time>_create_order-item.ts", async () => {
  const shop: DbSchema = { enums: [], tables: [table("order_items", [id("order_items")], [pk("order_items")])] };
  const template = new ImportTemplate(new ToolLakesService());
  const imported = template.plan(shop, [], { now: new Date("2026-12-29T12:00:00Z") }).tables[0]!;

  const paths: string[] = [];
  const write = spyOn(Bun, "write").mockImplementation((async (path: unknown) => { paths.push(String(path)); return 0; }) as any);
  try {
    await template.writeFiles(imported);
  } finally {
    write.mockRestore();
  }
  expect(paths).toEqual([
    "./src/database/lakes/tables/order-item.ts",
    `./src/database/lakes/migration/${imported.schema.migration}_create_order-item.ts`,
  ]);
});

test("an imported table is matched with a table -c table of the project by its camelCase key", () => {
  const shop: DbSchema = { enums: [], tables: [table("order_items", [id("order_items")], [pk("order_items")])] };
  const plan = new ImportTemplate(new ToolLakesService()).plan(shop, [{ name: "orderItem", class: "OrderItem", migration: "2026_12_01_100000" }]);
  expect(plan.tables).toEqual([]);
  expect(plan.skipped).toEqual([{ table: "order_items", reason: "already in the project (tables/)" }]);
});
