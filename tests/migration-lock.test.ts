import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { LakesPool } from "../src/database/lakes/pools/lakes-pool";
import { DB } from "../src/database/lakes/models/table";
import { MigrationLock } from "../src/database/lakes/ctl/migration-lock";

// the lock row of migrations and seeds, on a real SQLite file
const folder = mkdtempSync(path.join(tmpdir(), "lakesorm-lock-"));
let count = 0;

beforeEach(async () => {
  (LakesPool as unknown as { pools: Map<unknown, unknown> }).pools.clear();
  LakesPool.useDatabaseConfig({ driver: "sqlite", writes: [{ file: path.join(folder, `lock-${++count}.db`) }] });
  await DB.rawQuery("CREATE TABLE runs_lock (id INTEGER PRIMARY KEY, locked_at TEXT, locked_by TEXT)");
  await DB.rawQuery("INSERT INTO runs_lock (id) VALUES (1)");
});
afterEach(async () => {
  await DB.disconnect();
  LakesPool.resetDatabaseConfig();
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

test("refresh() keeps the lock: its time moves to now, so a long run doesn't let it expire", async () => {
  const lock = new MigrationLock(new LakesPool(), "runs");
  expect(await lock.acquire()).toBe(true);
  // as if the run had held it for 11 minutes: another run could take it
  await DB.rawQuery("UPDATE runs_lock SET locked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-11 minutes')");

  await lock.refresh();

  expect(await new MigrationLock(new LakesPool(), "runs").acquire()).toBe(false);
});

test("refresh() stops the run when another run took the lock over after it expired", async () => {
  const lock = new MigrationLock(new LakesPool(), "runs");
  await lock.acquire();
  await DB.rawQuery("UPDATE runs_lock SET locked_by = 'another-run'");

  await expect(lock.refresh()).rejects.toThrow("the lock of runs_lock was taken over by another run (a step took more than 10 minutes): stopped");
});
