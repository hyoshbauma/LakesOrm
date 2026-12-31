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

  files.toolService = { capitalizeFirstLetter: (t: string) => t[0]!.toUpperCase() + t.slice(1), migrationTimestamp: () => "2026_12_29_100000" };
  files.tableOf = async () => ({ schema: { name: "user", class: "User", migration: "" }, model: false, create: false });
  files.migrationTimes = async () => new Set();
  files.tableTemplate = { createFile: async () => { throw new Error("permission denied"); } };
  await expect(files.createTableFiles("users")).rejects.toThrow("permission denied");

  files.getDatabaseTable = async () => ({ schema: { name: "user", class: "User", migration: "2026_12_29_100000" }, model: true, create: true });
  files.tableTemplate = { deleteFile: async () => { throw new Error("permission denied"); } };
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
  files.tableOf = async () => { wrote = true; };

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

  // the same table, whichever way its name is typed: its files are found by the key's file name
  const asked: string[] = [];
  files.tableOf = async (fileName: string) => { asked.push(fileName); return { schema: { name: "orderItem", class: "OrderItem", migration: "2026_12_29_100000" }, model: true, create: true }; };
  for (const name of ["OrderItem", "order_item", "orderItem", "OrderItems"]) {
    expect((await files.getDatabaseTable(name))?.schema.name).toBe("orderItem");
  }
  expect(asked).toEqual(["order-item", "order-item", "order-item", "order-item"]);
});

test("lakes table -a reaches alterTableFiles", async () => {
  const calls: string[] = [];
  const facade = { alterTableFiles: async (name: string) => { calls.push(name); } };

  expect(await exitCodeOf(["table", "-a", "commande"], facade)).toBeUndefined();
  for (let i = 0; i < 40 && calls.length < 1; i++) await Bun.sleep(5);
  expect(calls).toEqual(["commande"]);
});

test("table -a refuses a table that table -c did not make", async () => {
  const files: any = Object.create(LakesFilesService.prototype);
  files.getDatabaseTable = async () => null;
  files.tablesPath = "./src/database/lakes/tables";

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

