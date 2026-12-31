import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DB } from "../src/database/lakes/models/table";
import { LakesPool } from "../src/database/lakes/pools/lakes-pool";
import { SeedCtl } from "../src/database/lakes/ctl/seed";
import { MigrationCtl } from "../src/database/lakes/ctl/migration";
import { CreateTableBuilder } from "../src/database/lakes/builder/query-schema";
import { lakesLogger, setLakesLogger } from "../src/database/lakes/tools/lakes-logger";

// the seed runner on real SQLite databases (files in a temporary folder): no server needed
interface Role { readonly id?: number; name: string }

const folder = mkdtempSync(path.join(tmpdir(), "lakesorm-seeds-"));
const src = path.resolve(import.meta.dir, "../src/database/lakes");
let count = 0;
const warnings: string[] = [];
const savedWaitTime = process.env.CONNECTION_WAIT_TIME;
// the logger other test files use, put back after
const savedLogger = lakesLogger();

// a seed file that inserts these role names with DB.table() (so it joins the seed's transaction)
const insertRoles = (names: string[], extra = "") => `
import { DB } from ${JSON.stringify(`${src}/models/table`)};
import { AbstractSeed } from ${JSON.stringify(`${src}/abstracts/seed`)};
export class Seed extends AbstractSeed {
  public async run(): Promise<void> {
    await DB.table("roles").insert(${JSON.stringify(names.map((name) => ({ name })))});
    ${extra}
  }
}
`;

// a SeedCtl that reads the seeds of a new folder made of these files
function runner(files: Record<string, string>): SeedCtl {
  const dir = path.join(folder, `seeds-${++count}`);
  mkdirSync(dir, { recursive: true });
  for (const [name, source] of Object.entries(files)) writeFileSync(path.join(dir, name), source);
  const svc = new SeedCtl();
  (svc as unknown as { seedsPath: string }).seedsPath = dir;
  return svc;
}

const roles = async () => (await DB.table<Role>("roles").selectQuery().orderBy("id").execute()).map((row) => row.name);

beforeAll(() => {
  delete process.env.CONNECTION_WAIT_TIME;
  // the fake pools other test files left (DB.disconnect() would try to end them)
  (LakesPool as unknown as { pools: Map<unknown, unknown> }).pools.clear();
  setLakesLogger({ info: () => {}, warn: (message) => warnings.push(message), error: () => {} });
});
beforeEach(async () => {
  warnings.length = 0;
  LakesPool.forgetWrites();
  LakesPool.useDatabaseConfig({ driver: "sqlite", writes: [{ file: path.join(folder, `test-${++count}.db`) }] });
  await new CreateTableBuilder<Role>("roles")
    .addColumn("id", "SERIAL", { primaryKey: true })
    .addColumn("name", "VARCHAR(50)", { unique: true })
    .execute();
});
afterEach(async () => {
  await DB.disconnect();
  LakesPool.resetDatabaseConfig();
});
afterAll(() => {
  setLakesLogger(savedLogger);
  if (savedWaitTime !== undefined) process.env.CONNECTION_WAIT_TIME = savedWaitTime;
  rmSync(folder, { recursive: true, force: true });
});

test("seeds run oldest first and are recorded once", async () => {
  const svc = runner({
    "20261231101600_members.ts": insertRoles(["member"]),
    "20261231101500_admins.ts": insertRoles(["admin"]),
  });

  const results = await svc.run();

  expect(results.map((r) => [r.name, r.status])).toEqual([["20261231101500_admins", "success"], ["20261231101600_members", "success"]]);
  expect(await roles()).toEqual(["admin", "member"]);
  const recorded = await DB.rawQuery<{ name: string; timestamp: number }>("SELECT name, timestamp FROM schema_seeds ORDER BY id");
  expect(recorded).toEqual([
    { name: "20261231101500_admins", timestamp: 20261231101500 },
    { name: "20261231101600_members", timestamp: 20261231101600 },
  ]);
});

test("a second run skips the seeds that ran, and runs the new ones", async () => {
  const files: Record<string, string> = { "1_admins.ts": insertRoles(["admin"]) };
  await runner(files).run();

  const results = await runner({ ...files, "2_members.ts": insertRoles(["member"]) }).run();

  expect(results.map((r) => [r.name, r.status])).toEqual([["1_admins", "skipped"], ["2_members", "success"]]);
  expect(await roles()).toEqual(["admin", "member"]);
});

test("again runs seeds that already ran, and keeps one record of each", async () => {
  const svc = runner({ "1_admins.ts": insertRoles(["admin"]) });
  await svc.run();
  await DB.rawQuery("DELETE FROM roles");

  const results = await svc.run({ again: true });

  expect(results.map((r) => r.status)).toEqual(["success"]);
  expect(await roles()).toEqual(["admin"]);
  expect(await DB.rawQuery("SELECT name FROM schema_seeds")).toEqual([{ name: "1_admins" }]);
});

test("a seed's own name and timestamp are used when it sets them", async () => {
  const source = insertRoles(["admin"]).replace("extends AbstractSeed {", "extends AbstractSeed {\n  protected name = 'roles';\n  protected timestamp = 5;");
  const results = await runner({ "admins.ts": source }).run();

  expect(results.map((r) => r.name)).toEqual(["roles"]);
  expect(await DB.rawQuery("SELECT name, timestamp FROM schema_seeds")).toEqual([{ name: "roles", timestamp: 5 }]);
});

test("only runs the seed named, by its name or its file", async () => {
  const files = { "1_admins.ts": insertRoles(["admin"]), "2_members.ts": insertRoles(["member"]) };

  expect((await runner(files).run({ only: "2_members" })).map((r) => r.name)).toEqual(["2_members"]);
  expect((await runner(files).run({ only: "1_admins.ts" })).map((r) => r.name)).toEqual(["1_admins"]);
  expect(await roles()).toEqual(["member", "admin"]);
  await expect(runner(files).run({ only: "nope" })).rejects.toThrow("no seed named nope in");
  await expect(runner(files).run({ only: "nope" })).rejects.toThrow("(seeds: 1_admins, 2_members)");
});

test("a failing seed is rolled back and not recorded; the seeds before it stay", async () => {
  const svc = runner({
    "1_admins.ts": insertRoles(["admin"]),
    "2_broken.ts": insertRoles(["member", "guest"], 'throw new Error("broken seed");'),
    "3_later.ts": insertRoles(["later"]),
  });

  await expect(svc.run()).rejects.toThrow("seed 2_broken failed and was rolled back: broken seed");

  expect(await roles()).toEqual(["admin"]);
  expect(await DB.rawQuery("SELECT name FROM schema_seeds")).toEqual([{ name: "1_admins" }]);
  // the lock was given back: the next run fixes it and goes on
  const results = await runner({ "1_admins.ts": insertRoles(["admin"]), "3_later.ts": insertRoles(["later"]) }).run();
  expect(results.map((r) => r.status)).toEqual(["skipped", "success"]);
});

test("a database error names the seed, never the values", async () => {
  const svc = runner({ "1_twice.ts": insertRoles(["secret-value", "secret-value"]) });

  const error = await svc.run().catch((e: Error) => e);

  expect((error as Error).message).toContain("seed 1_twice failed and was rolled back");
  expect((error as Error).message).not.toContain("secret-value");
  expect(await roles()).toEqual([]);
});

test("ctx.query runs inside the seed's transaction, with params", async () => {
  const source = `
export class Seed {
  async run(ctx) {
    await ctx.query("INSERT INTO roles (name) VALUES ($1)", ["raw"]);
    ctx.log("inserted");
    throw new Error("undo");
  }
}`;
  await expect(runner({ "1_raw.ts": source }).run()).rejects.toThrow("undo");
  expect(await roles()).toEqual([]);

  await runner({ "1_raw.ts": source.replace('throw new Error("undo");', "") }).run();
  expect(await roles()).toEqual(["raw"]);
});

test("a seed changed since it ran is not run again, with a warning; status lists it", async () => {
  await runner({ "1_admins.ts": insertRoles(["admin"]) }).run();
  const changed = runner({ "1_admins.ts": insertRoles(["admin", "owner"]), "2_members.ts": insertRoles(["member"]) });

  expect((await changed.status())).toEqual({ pending: ["2_members"], executed: ["1_admins"], changed: ["1_admins"], missing: [] });
  const results = await changed.run();

  expect(results.map((r) => r.status)).toEqual(["skipped", "success"]);
  expect(warnings).toEqual(["seed 1_admins changed since it ran; it is not run again (run it again with --again)"]);
  expect(await runner({}).status()).toEqual({ pending: [], executed: [], changed: [], missing: ["1_admins", "2_members"] });
});

test("no seed folder means no seeds", async () => {
  const svc = new SeedCtl();
  (svc as unknown as { seedsPath: string }).seedsPath = path.join(folder, "missing");

  expect(await svc.run()).toEqual([]);
});

test("seed files are checked: the Seed class, run(), one name each", async () => {
  await expect(runner({ "1_x.ts": "export class Other {}" }).run()).rejects.toThrow("seed 1_x.ts must export a class named Seed (export class Seed extends AbstractSeed)");
  await expect(runner({ "1_x.ts": "export class Seed {}" }).run()).rejects.toThrow("seed 1_x.ts must define run()");
  await expect(runner({ "1_x.ts": "export class Seed { name = 'a'; async run() {} }", "2_y.ts": "export class Seed { name = 'a'; async run() {} }" }).run())
    .rejects.toThrow("two seeds are named a");
  await expect(runner({ "1_x.ts": "export class Seed { run( }" }).run()).rejects.toThrow("seed 1_x.ts could not be loaded");
});

test("a run waits for no one: a lock held by a migration refuses it", async () => {
  await new MigrationCtl().initialize();
  await DB.rawQuery(`UPDATE ${MigrationCtl.TABLE}_lock SET locked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), locked_by = 'other'`);

  await expect(runner({ "1_admins.ts": insertRoles(["admin"]) }).run()).rejects.toThrow("could not acquire the migration lock: a migration or seed run may be going on");
  expect(await roles()).toEqual([]);
});

test("the lock is free again after a run", async () => {
  await runner({ "1_admins.ts": insertRoles(["admin"]) }).run();

  expect(await DB.rawQuery(`SELECT locked_by FROM ${MigrationCtl.TABLE}_lock`)).toEqual([{ lockedBy: null }]);
});
