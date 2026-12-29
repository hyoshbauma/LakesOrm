import { expect, spyOn, test } from "bun:test";
import { lakesOrmCtl } from "../src/database/ctl";
import { LakesFilesService } from "../src/database/lakes/lakes-files.service";

process.env.DB_DRIVER = "pgsql";

// runs the CLI with the given arguments against a fake facade and returns the exit code it asked for
async function exitCodeOf(args: string[], facade: object): Promise<number | undefined> {
  const argv = process.argv;
  const exit = spyOn(process, "exit").mockImplementation((() => undefined) as never);
  const error = spyOn(console, "error").mockImplementation(() => {});
  process.argv = ["bun", "lakes", ...args];
  try {
    lakesOrmCtl(facade as any);
    // the action runs asynchronously
    for (let i = 0; i < 40 && exit.mock.calls.length === 0; i++) await Bun.sleep(5);
    return exit.mock.calls[0]?.[0] as number | undefined;
  } finally {
    process.argv = argv;
    exit.mockRestore();
    error.mockRestore();
  }
}

test("a failing command exits with code 1 at once", async () => {
  const facade = { migrationUp: async () => { throw new Error("migration failed"); } };

  expect(await exitCodeOf(["migrate", "--up"], facade)).toBe(1);
});

test("a command that succeeds runs to the end and does not exit", async () => {
  let done = false;
  const facade = { migrationUp: async () => { await Bun.sleep(5); done = true; } };

  expect(await exitCodeOf(["migrate", "--up"], facade)).toBeUndefined();
  expect(done).toBe(true);
});

test("table file failures reach the command line", async () => {
  const files: any = Object.create(LakesFilesService.prototype);

  files.tableNamesFactory = () => ({ name: "users" });
  files.addTableJson = async () => { throw new Error("table already created"); };
  await expect(files.createTableFiles("users")).rejects.toThrow("table already created");

  files.getDatabaseTable = async () => ({ name: "users" });
  files.deleteTableJson = async () => { throw new Error("permission denied"); };
  await expect(files.deleteTableFiles("users")).rejects.toThrow("permission denied");
});

test("lakes key -g / -g --force / -s reach generateAppKey, and a refused key exits with code 1", async () => {
  const calls: unknown[] = [];
  const facade = { generateAppKey: async (options: unknown) => { calls.push(options); } };

  expect(await exitCodeOf(["key", "-g"], facade)).toBeUndefined();
  expect(await exitCodeOf(["key", "-g", "--force"], facade)).toBeUndefined();
  expect(await exitCodeOf(["key", "--show"], facade)).toBeUndefined();
  for (let i = 0; i < 40 && calls.length < 3; i++) await Bun.sleep(5);
  expect(calls).toEqual([
    { force: undefined, show: undefined },
    { force: true, show: undefined },
    { force: undefined, show: true },
  ]);

  const refusing = { generateAppKey: async () => { throw new Error("APP_KEY is already set"); } };
  expect(await exitCodeOf(["key", "-g"], refusing)).toBe(1);
});

test("a table name that is not a plain identifier is refused before any file is written", async () => {
  const files: any = Object.create(LakesFilesService.prototype);
  let wrote = false;
  files.addTableJson = async () => { wrote = true; };

  for (const name of ["../users", "user table", "1users", ""]) {
    await expect(files.createTableFiles(name)).rejects.toThrow("LakesORM:");
  }
  expect(wrote).toBe(false);
});

test("table -c names follow the naming strategy: a camelCase key and class, a snake_case plural SQL table", async () => {
  const { naming } = await import("../src/database/lakes/hydrator/lakes-naming");
  for (const name of ["OrderItem", "orderItem", "order_item", "ORDER_ITEM", "Order_Item", "OrderItems", "order_items", "ORDER_ITEMS"]) {
    expect(naming.toTableKey(name)).toBe("orderItem");
  }
  expect(naming.toTableKey("User")).toBe("user");
  expect(naming.toTableKey("USERS")).toBe("user");
  expect(naming.toTableName("orderItem")).toBe("order_items");
  expect(naming.toTableName("user")).toBe("users");
});

test("a table name gets an s only where English adds one, and never a second one", async () => {
  const { naming } = await import("../src/database/lakes/hydrator/lakes-naming");
  const cases: [string, string, string][] = [
    // name given to table -c, key, SQL table
    ["OrderItems", "orderItem", "order_items"],
    ["Users", "user", "users"],
    ["Category", "category", "categories"],
    ["ProductCategories", "productCategory", "product_categories"],
    ["Status", "status", "statuses"],
    ["statuses", "status", "statuses"],
    ["Address", "address", "addresses"],
    ["Box", "box", "boxes"],
    ["Branch", "branch", "branches"],
    ["House", "house", "houses"],
    ["houses", "house", "houses"],
    ["Key", "key", "keys"],
    ["Person", "person", "persons"],
  ];
  for (const [name, key, table] of cases) {
    expect(naming.toTableKey(name)).toBe(key);
    expect(naming.toTableName(key)).toBe(table);
    expect(naming.toTableName(name)).toBe(table);
  }
  expect(naming.toFileName("orderItem")).toBe("order-item");
  expect(naming.toFileName("userLoginEvent")).toBe("user-login-event");
  expect(naming.toFileName("user")).toBe("user");

  const files: any = Object.create(LakesFilesService.prototype);
  files.toolService = { capitalizeFirstLetter: (text: string) => text.charAt(0).toUpperCase() + text.slice(1), migrationTimestamp: () => "2026_12_29_100000" };
  expect(files.tableNamesFactory("order_item")).toEqual({ name: "orderItem", class: "OrderItem", migration: "2026_12_29_100000" });

  // the same table, whichever way its name is typed
  files.databaseTables = async () => [{ name: "orderItem", class: "OrderItem", migration: "2026_12_29_100000" }];
  for (const name of ["OrderItem", "order_item", "orderItem"]) {
    expect((await files.getDatabaseTable(name))?.name).toBe("orderItem");
  }
});

test("lakes table -a reaches alterTableFiles", async () => {
  const calls: string[] = [];
  const facade = { alterTableFiles: async (name: string) => { calls.push(name); } };

  expect(await exitCodeOf(["table", "-a", "commande"], facade)).toBeUndefined();
  for (let i = 0; i < 40 && calls.length < 1; i++) await Bun.sleep(5);
  expect(calls).toEqual(["commande"]);
});

test("table -a writes an alter migration with a new time, kept in database.json", async () => {
  const files: any = Object.create(LakesFilesService.prototype);
  const table = { name: "commande", class: "Commande", migration: "2026_12_26_100000" };
  const database = { name: "lakes", tables: [table], tableCount: 1, migration: [] };
  const times = ["2026_12_26_100000", "2026_12_26_100001"];
  const written: unknown[] = [];

  files.databaseTables = async () => database.tables;
  files.getDatabaseTable = async () => table;
  files.getDbJsonSchema = async () => database;
  files.updateDbSchema = async () => {};
  files.tableNamesFactory = () => ({ migration: times.shift() ?? "2026_12_26_100002" });
  files.migrationTemplate = {
    createAlterFile: async (t: unknown, timestamp: string) => { written.push([t, timestamp]); return `${timestamp}_alter_commande`; },
  };

  // the table's own time is taken: the next second is used
  expect(await files.alterTableFiles("commande")).toBe("2026_12_26_100001_alter_commande");
  expect(written).toEqual([[table, "2026_12_26_100001"]]);
  expect((table as any).alterations).toEqual(["2026_12_26_100001"]);
});

test("table -a refuses a table that table -c did not make", async () => {
  const files: any = Object.create(LakesFilesService.prototype);
  files.getDatabaseTable = async () => null;

  await expect(files.alterTableFiles("commande")).rejects.toThrow("bun lakes table -c commande");
});

test("lakes table -d -a deletes only the alter migrations; table -d still deletes everything", async () => {
  const calls: string[][] = [];
  const facade = {
    alterTableFiles: async (name: string) => { calls.push(["alter", name]); },
    deleteAlterFiles: async (name: string) => { calls.push(["deleteAlter", name]); },
    deleteTableFiles: async (name: string) => { calls.push(["delete", name]); },
  };

  for (const args of [["table", "-d", "-a", "commande"], ["table", "-a", "commande", "-d"], ["table", "-d", "commande"]]) {
    const before = calls.length;
    expect(await exitCodeOf(args, facade)).toBeUndefined();
    for (let i = 0; i < 40 && calls.length === before; i++) await Bun.sleep(5);
  }
  expect(calls).toEqual([["deleteAlter", "commande"], ["deleteAlter", "commande"], ["delete", "commande"]]);

  // -d with no name and no -a, or two different tables, is refused
  expect(await exitCodeOf(["table", "-d"], { deleteTableFiles: async () => {} })).toBe(1);
  expect(await exitCodeOf(["table", "-d", "users", "-a", "commande"], { deleteAlterFiles: async () => {} })).toBe(1);
});

test("table -d -a deletes the alter migration files and forgets them in database.json, keeping the table", async () => {
  const files: any = Object.create(LakesFilesService.prototype);
  const table = { name: "commande", class: "Commande", migration: "2026_12_26_100000", alterations: ["2026_12_26_100001", "2026_12_26_100002"] };
  const database = { name: "lakes", tables: [table], tableCount: 1, migration: [] };
  const deleted: string[] = [];
  let saved = 0;

  files.getDatabaseTable = async () => ({ ...table });
  files.getDbJsonSchema = async () => database;
  files.updateDbSchema = async () => { saved++; };
  files.migrationTemplate = {
    deleteAlterFiles: async (t: any) => { const names = t.alterations.map((s: string) => `${s}_alter_${t.name}`); deleted.push(...names); return names; },
    deleteFile: async () => { throw new Error("the create migration must stay"); },
  };
  files.tableTemplate = { deleteFile: async () => { throw new Error("the model must stay"); } };

  expect(await files.deleteAlterFiles("commande")).toEqual(["2026_12_26_100001_alter_commande", "2026_12_26_100002_alter_commande"]);
  expect(deleted.length).toBe(2);
  expect(database.tables).toEqual([{ name: "commande", class: "Commande", migration: "2026_12_26_100000" } as any]);
  expect(saved).toBe(1);

  // nothing to delete: nothing written
  files.getDatabaseTable = async () => ({ name: "commande", class: "Commande", migration: "2026_12_26_100000" });
  expect(await files.deleteAlterFiles("commande")).toEqual([]);
  expect(saved).toBe(1);

  files.getDatabaseTable = async () => null;
  await expect(files.deleteAlterFiles("ghosts")).rejects.toThrow("no table named ghosts");
});
