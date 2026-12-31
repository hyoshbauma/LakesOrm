import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { LakesFilesService } from "../src/database/lakes/lakes-files.service";
import { TableTemplate } from "../src/database/lakes/templates/table.template";
import { MigrationTemplate } from "../src/database/lakes/templates/migration.template";
import { ImportTemplate } from "../src/database/lakes/templates/import.template";
import { ToolLakesService } from "../src/database/lakes/tools/tools.service";
import { lakesLogger, setLakesLogger } from "../src/database/lakes/tools/lakes-logger";

// `lakes table` on real files: the tables are read from the project's files (models and migrations), as the
// seeds are; there is no database.json. The CLI writes relative to the project's folder, so the tests run in one.
const home = process.cwd();
const savedLogger = lakesLogger();
let folder = "";
let times: string[] = [];

const tables = "src/database/lakes/tables";
const migrations = "src/database/lakes/migration";
const schema = "src/database/lakes/interfaces/schema.ts";

// a LakesFilesService whose migration times are these, one per call
function service(): any {
  const tools = new ToolLakesService();
  (tools as any).migrationTimestamp = () => times.length > 1 ? times.shift()! : times[0]!;
  return new LakesFilesService(tools, new TableTemplate(), new MigrationTemplate(tools), new ImportTemplate(tools));
}
const ls = (dir: string) => (existsSync(dir) ? readdirSync(dir).sort() : []);

beforeAll(() => { setLakesLogger({ info: () => {}, warn: () => {}, error: () => {} }); });
beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "lakesorm-table-files-"));
  process.chdir(folder);
  times = ["2026_12_31_100000"];
});
afterEach(() => {
  process.chdir(home);
  rmSync(folder, { recursive: true, force: true });
});
afterAll(() => { setLakesLogger(savedLogger); });

test("table -c writes the model, its create migration and schema.ts; no database.json", async () => {
  await service().createTableFiles("OrderItem");

  expect(ls(tables)).toEqual(["order-item.ts"]);
  expect(ls(migrations)).toEqual(["2026_12_31_100000_create_order-item.ts"]);
  expect(readFileSync(schema, "utf8")).toContain('import type { OrderItem } from "../tables/order-item";');
  expect(readFileSync(schema, "utf8")).toContain("  orderItem : OrderItem;");
  expect(existsSync("src/database/data/database.json")).toBe(false);
});

test("a table whose files are there is refused, whichever way its name is typed, and nothing is written twice", async () => {
  await service().createTableFiles("OrderItem");
  times = ["2026_12_31_100500"];

  for (const name of ["OrderItem", "orderItem", "order_item", "OrderItems"]) {
    await expect(service().createTableFiles(name)).rejects.toThrow(`table orderItem already exists: ./${tables}/order-item.ts`);
  }
  expect(ls(tables)).toEqual(["order-item.ts"]);
  expect(ls(migrations)).toEqual(["2026_12_31_100000_create_order-item.ts"]);
});

test("a create migration left without its model is refused too: delete it first", async () => {
  await service().createTableFiles("User");
  rmSync(`${tables}/user.ts`);
  times = ["2026_12_31_100500"];

  await expect(service().createTableFiles("User")).rejects.toThrow(
    `table user already has a create migration: ./${migrations}/2026_12_31_100000_create_user.ts; delete it first (bun lakes table -d user)`,
  );
  expect(ls(tables)).toEqual([]);

  // table -d finds the leftover migration by its file name and deletes it
  await service().deleteTableFiles("User");
  expect(ls(migrations)).toEqual([]);
  await service().createTableFiles("User");
  expect(ls(tables)).toEqual(["user.ts"]);
});

test("a new migration takes a time no migration file has, also a file the CLI didn't write", async () => {
  mkdirSync(migrations, { recursive: true });
  writeFileSync(`${migrations}/2026_12_31_100000_add_index.ts`, "export class Migration {}");
  times = ["2026_12_31_100000", "2026_12_31_100001"];

  await service().createTableFiles("User");
  expect(ls(migrations)).toEqual(["2026_12_31_100000_add_index.ts", "2026_12_31_100001_create_user.ts"]);
});

test("table -a writes alter migrations found later by their file names; -d -a deletes them only; -d deletes everything", async () => {
  await service().createTableFiles("Commande");
  times = ["2026_12_31_100000", "2026_12_31_100100"];
  expect(await service().alterTableFiles("commande")).toBe("2026_12_31_100100_alter_commande");
  times = ["2026_12_31_100200"];
  await service().alterTableFiles("Commande");
  expect(ls(migrations)).toEqual([
    "2026_12_31_100000_create_commande.ts", "2026_12_31_100100_alter_commande.ts", "2026_12_31_100200_alter_commande.ts",
  ]);

  expect(await service().deleteAlterFiles("commande")).toEqual(["2026_12_31_100100_alter_commande", "2026_12_31_100200_alter_commande"]);
  expect(ls(migrations)).toEqual(["2026_12_31_100000_create_commande.ts"]);
  expect(await service().deleteAlterFiles("commande")).toEqual([]);

  times = ["2026_12_31_100300"];
  await service().alterTableFiles("commande");
  await service().deleteTableFiles("commande");
  expect(ls(tables)).toEqual([]);
  expect(ls(migrations)).toEqual([]);
  expect(readFileSync(schema, "utf8")).not.toContain("commande");
});

test("table -a, -d and seed -t refuse a table without files", async () => {
  await expect(service().alterTableFiles("ghost")).rejects.toThrow(`no table named ghost: no model file ./${tables}/ghost.ts; create it first (bun lakes table -c ghost)`);
  await expect(service().deleteTableFiles("ghost")).rejects.toThrow("no table named ghost: no model file or migration of it");
  await expect(service().seedTable("ghost")).rejects.toThrow(`no table named ghost: no model file ./${tables}/ghost.ts`);
});

test("schema.ts lists the model files, by the interface their class extends BaseModel with; other files are left out", async () => {
  await service().createTableFiles("User");
  mkdirSync(tables, { recursive: true });
  writeFileSync(`${tables}/person.ts`, `import { BaseModel } from "lakesorm";\nexport interface Human { id?: number }\nexport class PersonTable extends BaseModel<Human> {}\n`);
  writeFileSync(`${tables}/helpers.ts`, "export const x = 1;\n");
  times = ["2026_12_31_100500"];
  await service().createTableFiles("Order");

  const text = readFileSync(schema, "utf8");
  expect(text).toContain('import type { Human } from "../tables/person";');
  expect(text).toContain("  person : Human;");
  expect(text).toContain("  user : User;");
  expect(text).toContain("  order : Order;");
  expect(text).not.toContain("helpers");

  // seed -t finds a table by its model file, with its interface
  expect(await service().seedTable("person")).toEqual({ name: "person", class: "Human", migration: "" });
  expect(await service().seedTable("Users")).toEqual({ name: "user", class: "User", migration: "2026_12_31_100000" });
});
