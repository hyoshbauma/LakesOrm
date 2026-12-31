import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { lakesOrmCtl } from "../src/database/ctl";
import { SeedTemplate } from "../src/database/lakes/templates/seed.template";
import { SeedCtl } from "../src/database/lakes/ctl/seed";
import { LakesCtlService } from "../src/database/lakes/ctl/lakes-ctl.service";
import { LakesPool } from "../src/database/lakes/pools/lakes-pool";
import { DB } from "../src/database/lakes/models/table";
import { CreateTableBuilder } from "../src/database/lakes/builder/query-schema";
import { lakesLogger, setLakesLogger } from "../src/database/lakes/tools/lakes-logger";
import type { TableSchema } from "../src/database/lakes/interfaces/structure";

// `lakes seed`: the seed files (SeedTemplate), the command line, and what LakesCtlService prints
const folder = mkdtempSync(path.join(tmpdir(), "lakesorm-seed-cli-"));
const root = path.resolve(import.meta.dir, "..");
const savedLogger = lakesLogger();
const lines: string[] = [];
let count = 0;

// a SeedTemplate writing in a new folder, with these times one after the other
function template(...times: string[]): { svc: SeedTemplate; dir: string } {
  const dir = path.join(folder, `seeds-${++count}`);
  let call = 0;
  const tools = { migrationTimestamp: () => times[Math.min(call++, times.length - 1)] ?? "2026_12_31_101500" };
  const svc = new SeedTemplate(tools as never);
  (svc as unknown as { seedsPath: string }).seedsPath = dir;
  return { svc, dir };
}

const userTable: TableSchema = { name: "orderItem", class: "OrderItem", migration: "2026_12_30_090000" };

beforeAll(() => {
  setLakesLogger({ info: (message) => lines.push(message), warn: (message) => lines.push(message), error: (message) => lines.push(message) });
});
afterEach(() => { lines.length = 0; });
afterAll(() => {
  setLakesLogger(savedLogger);
  rmSync(folder, { recursive: true, force: true });
});

// ---- names and files ----

test("a seed's name is kebab-case; a name with other characters is refused", () => {
  expect(SeedTemplate.seedName("roles")).toBe("roles");
  expect(SeedTemplate.seedName("demoUsers")).toBe("demo-users");
  expect(SeedTemplate.seedName("DemoUsers")).toBe("demo-users");
  expect(SeedTemplate.seedName("demo_users")).toBe("demo-users");
  expect(SeedTemplate.seedName(" demo-users ")).toBe("demo-users");
  expect(() => SeedTemplate.seedName("1roles")).toThrow('"1roles" is not a valid seed name');
  expect(() => SeedTemplate.seedName("../roles")).toThrow("is not a valid seed name");
  expect(() => SeedTemplate.seedName("ro les")).toThrow("is not a valid seed name");
});

test("seed -c writes <timestamp>_<name>.ts with the seed's name and timestamp", async () => {
  const { svc, dir } = template("2026_12_31_101500");

  const file = await svc.createFile("demoUsers");

  expect(file).toBe("2026_12_31_101500_demo-users.ts");
  const source = readFileSync(path.join(dir, file), "utf8");
  expect(source).toContain('import { AbstractSeed } from "lakesorm";');
  expect(source).toContain("export class Seed extends AbstractSeed {");
  expect(source).toContain("protected override name = 'demo-users';");
  expect(source).toContain("protected override timestamp = 20261231101500;");
  expect(source).toContain("public override production = false;");
  expect(source).toContain("this.insertInChunks(model, rows)");
  expect(source).toContain("await DB.table('demo_users')");
  expect(lines).toEqual([` - seed demo-users created: ${dir}/2026_12_31_101500_demo-users.ts`]);
});

test("seed -c -t writes a seed that inserts into the table's model", async () => {
  const { svc, dir } = template("2026_12_31_101500");

  const source = readFileSync(path.join(dir, await svc.createFile("items", userTable)), "utf8");

  expect(source).toContain('import { OrderItemTable } from "../tables/order-item";');
  expect(source).toContain("await new OrderItemTable().insert([");
  expect(source).not.toContain("DB.table");
});

test("a seed of the same name is refused; two seeds made in the same second get different times", async () => {
  const { svc } = template("2026_12_31_101500", "2026_12_31_101500", "2026_12_31_101501");

  await svc.createFile("roles");
  await expect(svc.createFile("roles")).rejects.toThrow("a seed named roles is already there: 2026_12_31_101500_roles.ts");
  expect(await svc.createFile("plans")).toBe("2026_12_31_101501_plans.ts");
});

test("seed -d deletes the file by its name or file name; an unknown name lists the seeds", async () => {
  const { svc, dir } = template("2026_12_31_101500", "2026_12_31_101501", "2026_12_31_101502");
  await svc.createFile("roles");
  await svc.createFile("demoUsers");
  await svc.createFile("plans");

  expect(await svc.deleteFile("roles")).toBe("2026_12_31_101500_roles.ts");
  expect(await svc.deleteFile("demoUsers")).toBe("2026_12_31_101501_demo-users.ts");
  expect(await svc.deleteFile("2026_12_31_101502_plans.ts")).toBe("2026_12_31_101502_plans.ts");
  expect(readdirSync(dir)).toEqual([]);
  await expect(svc.deleteFile("roles")).rejects.toThrow("no seed named roles in");
  expect(lines).toContain(" - seed 2026_12_31_101500_roles.ts deleted; the rows it wrote stay in the database");
});

// ---- a generated seed runs ----

test("a generated seed compiles and runs with the seed runner", async () => {
  const { svc, dir } = template("2026_12_31_101500");
  const file = await svc.createFile("roles");
  // the project imports "lakesorm"; here, this repo's entry point
  const source = readFileSync(path.join(dir, file), "utf8")
    .replace('from "lakesorm";', `from ${JSON.stringify(`${root}/index.ts`)};\nimport { DB } from ${JSON.stringify(`${root}/index.ts`)};`)
    .replace("// with a table that has none (import { DB } from \"lakesorm\"): await DB.table('roles')", "await DB.table('roles')")
    .replaceAll(".insert([{ ... }]);", '.insert([{ name: "admin" }]);');
  writeFileSync(path.join(dir, file), source);

  (LakesPool as unknown as { pools: Map<unknown, unknown> }).pools.clear();
  LakesPool.useDatabaseConfig({ driver: "sqlite", writes: [{ file: path.join(folder, "run.db") }] });
  try {
    await new CreateTableBuilder<{ id?: number; name: string }>("roles").addColumn("id", "SERIAL", { primaryKey: true }).addColumn("name", "VARCHAR(50)").execute();
    const runner = new SeedCtl();
    (runner as unknown as { seedsPath: string }).seedsPath = dir;
    (runner as unknown as { migrations: { migrationsPath: string } }).migrations.migrationsPath = path.join(dir, "no-migrations");

    expect((await runner.run()).map((r) => [r.name, r.status])).toEqual([["roles", "success"]]);
    expect(await DB.rawQuery("SELECT name FROM roles")).toEqual([{ name: "admin" }]);
    expect(await DB.rawQuery("SELECT name, timestamp FROM schema_seeds")).toEqual([{ name: "roles", timestamp: 20261231101500 }]);
  } finally {
    await DB.disconnect();
    LakesPool.resetDatabaseConfig();
  }
});

// ---- what LakesCtlService prints ----

// a LakesCtlService with this seed runner and files service, and nothing else that touches a database
function service(seedCtl: object, files: object = {}, seeds: object = {}): LakesCtlService {
  const migrations = { close: async () => {} };
  return new LakesCtlService(migrations as never, files as never, undefined, undefined, undefined, undefined, undefined, seedCtl as never, seeds as never);
}

test("seed -r prints a summary: run, skipped, and nothing to run", async () => {
  const results = [
    { name: "roles", status: "skipped", reason: "already run", duration: 0 },
    { name: "demo-users", status: "success", duration: 12 },
  ];
  let given: unknown;
  await service({ run: async (options: unknown) => { given = options; return results; } }).seedRun({ only: "demo-users", again: true });

  expect(given).toEqual({ only: "demo-users", again: true });
  expect(lines).toEqual(["\nSeed summary:", "  SKIP roles (already run)", "  OK demo-users (12 ms)"]);

  lines.length = 0;
  await service({ run: async () => [{ name: "sample", status: "skipped", reason: "not for production", duration: 0 }] }).seedRun();
  expect(lines).toEqual(["\nSeed summary:", "LAKES_ENV is production: only the seeds with production = true run", "  SKIP sample (not for production)"]);

  lines.length = 0;
  await service({ run: async () => [] }).seedRun();
  expect(lines).toEqual(["No seed to run (bun lakes seed -c <name> makes one)"]);
});

test("seed -s prints the seeds run, pending, changed and missing", async () => {
  const status = { executed: ["roles", "plans"], pending: ["demo-users"], changed: ["plans"], missing: ["old"] };
  await service({ status: async () => status }).seedStatus();

  expect(lines).toEqual([
    "\nSeeds run:", "  [x] roles", "  [x] plans (changed since it ran: seed -r --again runs it again)",
    "\nPending seeds:", "  [ ] demo-users",
    "\nRun, but their file is gone:", "  [?] old",
  ]);
});

test("the pool is closed after a seed run, also when it fails", async () => {
  let closed = 0;
  const migrations = { close: async () => { closed++; } };
  const svc = new LakesCtlService(migrations as never, {} as never, undefined, undefined, undefined, undefined, undefined,
    { run: async () => { throw new Error("seed roles failed"); } } as never);

  await expect(svc.seedRun()).rejects.toThrow("seed roles failed");
  expect(closed).toBe(1);
});

test("seed -c -t looks the table up in database.json", async () => {
  let written: unknown[] = [];
  const files = { seedTable: async (name: string) => ({ ...userTable, name }) };
  const seeds = { createFile: async (...args: unknown[]) => { written = args; return "f.ts"; } };

  await service({}, files, seeds).createSeedFile("items", { table: "orderItem" });
  expect(written).toEqual(["items", { ...userTable, name: "orderItem" }]);

  await service({}, files, seeds).createSeedFile("roles");
  expect(written).toEqual(["roles", undefined]);
});

test("table -c -s: the seed name is checked first, then the table files, then a seed that inserts into the model", async () => {
  const order: unknown[][] = [];
  const files = {
    createTableFiles: async (name: string) => { order.push(["table", name]); },
    seedTable: async (name: string) => { order.push(["lookup", name]); return { ...userTable, name: "orderItem" }; },
  };
  const seeds = {
    freeName: async (name: string) => { order.push(["free", name]); return SeedTemplate.seedName(name); },
    createFile: async (...args: unknown[]) => { order.push(["seed", ...args]); return "f.ts"; },
  };

  await service({}, files, seeds).createTableFiles("OrderItems", { seed: true });
  expect(order).toEqual([
    ["free", "orderItem"],
    ["table", "OrderItems"],
    ["lookup", "OrderItems"],
    ["seed", "order-item", { ...userTable, name: "orderItem" }],
  ]);

  // without -s: only the table files
  order.length = 0;
  await service({}, files, seeds).createTableFiles("User");
  expect(order).toEqual([["table", "User"]]);
});

test("table -c -s with a seed of that name already there writes nothing", async () => {
  const { svc, dir } = template("2026_12_31_101500");
  await svc.createFile("orderItem");
  let tables = 0;
  const files = { createTableFiles: async () => { tables++; } };

  await expect(service({}, files, svc).createTableFiles("OrderItem", { seed: true }))
    .rejects.toThrow("a seed named order-item is already there: 2026_12_31_101500_order-item.ts");
  expect(tables).toBe(0);
  expect(readdirSync(dir)).toEqual(["2026_12_31_101500_order-item.ts"]);
});

// ---- the command line ----

// runs the CLI with these arguments on a fake facade; returns the exit code it asked for and the calls made
async function cli(args: string[]): Promise<{ code: number | undefined; calls: unknown[][] }> {
  const calls: unknown[][] = [];
  const record = (name: string) => async (...rest: unknown[]) => { calls.push([name, ...rest]); };
  const facade = { createTableFiles: record("table"), createSeedFile: record("create"), seedRun: record("run"), seedStatus: record("status"), deleteSeedFile: record("delete"), seedExportTables: record("export") };
  const argv = process.argv;
  const exit = spyOn(process, "exit").mockImplementation((() => undefined) as never);
  const error = spyOn(console, "error").mockImplementation(() => {});
  const write = spyOn(process.stderr, "write").mockImplementation(() => true);
  process.argv = ["bun", "lakes", ...args];
  try {
    lakesOrmCtl(facade as never);
    for (let i = 0; i < 40 && exit.mock.calls.length === 0 && calls.length === 0; i++) await Bun.sleep(5);
    return { code: exit.mock.calls[0]?.[0] as number | undefined, calls };
  } finally {
    process.argv = argv;
    exit.mockRestore();
    error.mockRestore();
    write.mockRestore();
  }
}

test("lakes seed -c / -t / -r / --again / -s / -d reach their methods", async () => {
  expect((await cli(["seed", "-c", "roles"])).calls).toEqual([["create", "roles", { table: undefined }]]);
  expect((await cli(["seed", "-c", "items", "-t", "orderItem"])).calls).toEqual([["create", "items", { table: "orderItem" }]]);
  expect((await cli(["seed", "-r"])).calls).toEqual([["run", { only: undefined, again: undefined }]]);
  expect((await cli(["seed", "-r", "roles", "--again"])).calls).toEqual([["run", { only: "roles", again: true }]]);
  expect((await cli(["seed", "-r", "-a"])).calls).toEqual([["run", { only: undefined, again: true }]]);
  expect((await cli(["seed", "-s"])).calls).toEqual([["status"]]);
  expect((await cli(["seed", "-d", "roles"])).calls).toEqual([["delete", "roles"]]);
  expect((await cli(["seed", "-e"])).calls).toEqual([["export", { tables: undefined, limit: undefined }]]);
  expect((await cli(["seed", "-e", "users, orders", "--limit", "50"])).calls).toEqual([["export", { tables: ["users", "orders"], limit: 50 }]]);
});

test("lakes table -c -s User asks for the seed too; -s without -c, or no name, is refused", async () => {
  expect((await cli(["table", "-c", "-s", "OrderItem"])).calls).toEqual([["table", "OrderItem", { seed: true }]]);
  expect((await cli(["table", "--create", "--seed", "User"])).calls).toEqual([["table", "User", { seed: true }]]);
  expect((await cli(["table", "-c", "User", "-s"])).calls).toEqual([["table", "User", { seed: true }]]);
  expect((await cli(["table", "-c", "User", "-s", "User"])).calls).toEqual([["table", "User", { seed: true }]]);
  expect((await cli(["table", "-c", "User"])).calls).toEqual([["table", "User", { seed: false }]]);
  for (const args of [["table", "-s"], ["table", "-s", "User"], ["table", "-c"], ["table", "-c", "-s"], ["table", "-c", "User", "-s", "Order"]]) {
    expect((await cli(args)).code).toBe(1);
  }
});

test("lakes seed refuses flags that don't go together, and exits with code 1", async () => {
  for (const args of [["seed"], ["seed", "-c", "a", "-r"], ["seed", "-s", "-d", "a"], ["seed", "-t", "user"], ["seed", "--again"], ["seed", "-s", "--again"], ["seed", "-e", "-s"], ["seed", "--limit", "5"], ["seed", "-r", "-l", "5"]]) {
    // process.exit is a fake here, so the action may go on after it; the real CLI stops at the exit
    expect((await cli(args)).code).toBe(1);
  }
});
