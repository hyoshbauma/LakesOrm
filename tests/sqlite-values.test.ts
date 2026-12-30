import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DB } from "../src/database/lakes/models/table";
import { LakesPool } from "../src/database/lakes/pools/lakes-pool";
import { fromSqlite } from "../src/database/lakes/pools/sqlite-pool";
import { CreateTableBuilder } from "../src/database/lakes/builder/query-schema";

// values read back from SQLite as PostgreSQL's driver gives them, by the columns' declared types
interface Event {
  readonly id?: number;
  title: string;
  active: boolean;
  day: Date;
  startsAt: Date;
  details: { tags: string[]; level: number } | null;
  visits: number;
}

const folder = mkdtempSync(path.join(tmpdir(), "lakesorm-sqlite-values-"));
let file = 0;
const savedWaitTime = process.env.CONNECTION_WAIT_TIME;
const events = () => DB.table<Event>("events");

async function createEvents(): Promise<void> {
  await new CreateTableBuilder<Event>("events")
    .addColumn("id", "SERIAL", { primaryKey: true })
    .addColumn("title", "VARCHAR(255)")
    .addColumn("active", "BOOLEAN", { default: "false" })
    .addColumn("day", "DATE", { nullable: true })
    .addColumn("startsAt", "TIMESTAMP WITH TIME ZONE", { nullable: true })
    .addColumn("details", "JSONB", { nullable: true })
    .addColumn("visits", "BIGINT", { default: 0 })
    .execute();
}

beforeAll(() => {
  delete process.env.CONNECTION_WAIT_TIME;
  // the fake pools other test files left (DB.disconnect() would try to end them)
  (LakesPool as unknown as { pools: Map<unknown, unknown> }).pools.clear();
});
beforeEach(() => {
  LakesPool.forgetWrites();
  LakesPool.useDatabaseConfig({ driver: "sqlite", writes: [{ file: path.join(folder, `test-${++file}.db`) }] });
});
afterEach(async () => {
  await DB.disconnect();
  LakesPool.resetDatabaseConfig();
});
afterAll(() => {
  if (savedWaitTime !== undefined) process.env.CONNECTION_WAIT_TIME = savedWaitTime;
});

test("fromSqlite() reads a value by its column's declared type", () => {
  expect(fromSqlite(1, "BOOLEAN")).toBe(true);
  expect(fromSqlite(0, "boolean")).toBe(false);
  expect(fromSqlite("yes", "BOOLEAN")).toBe("yes");

  expect(fromSqlite("2026-12-29", "DATE")).toEqual(new Date(2026, 11, 29));
  expect(fromSqlite("29/12/2026", "DATE")).toBe("29/12/2026");
  // a Date the application sent: its local day
  const sent = new Date(2026, 11, 29, 15, 30);
  expect(fromSqlite(sent.toISOString(), "DATE")).toEqual(new Date(2026, 11, 29));

  expect(fromSqlite("2026-12-29T10:00:00.000Z", "TIMESTAMP WITH TIME ZONE")).toEqual(new Date("2026-12-29T10:00:00.000Z"));
  // SQLite's CURRENT_TIMESTAMP: UTC, without a zone
  expect(fromSqlite("2026-12-29 10:00:00", "TIMESTAMP")).toEqual(new Date("2026-12-29T10:00:00Z"));
  expect(fromSqlite("2026-12-29T10:00:00+02:00", "DATETIME")).toEqual(new Date("2026-12-29T08:00:00Z"));
  expect(fromSqlite("2026-12-29", "TIMESTAMP")).toEqual(new Date("2026-12-29T00:00:00Z"));
  expect(fromSqlite("soon", "TIMESTAMP")).toBe("soon");

  expect(fromSqlite('{"a":[1,2]}', "JSONB")).toEqual({ a: [1, 2] });
  expect(fromSqlite('"text"', "JSON")).toBe("text");
  expect(fromSqlite(5, "JSON")).toBe(5);
  expect(fromSqlite("{not json", "JSON")).toBe("{not json");

  expect(fromSqlite("x", "TEXT")).toBe("x");
  expect(fromSqlite(7, null)).toBe(7);
  expect(fromSqlite(null, "BOOLEAN")).toBeNull();
});

test("a row written with JavaScript values comes back with the same types", async () => {
  await createEvents();
  const startsAt = new Date("2026-12-31T22:30:00.000Z");

  const created = await events().create({
    title: "Party", active: true, day: new Date(2026, 11, 31), startsAt, details: { tags: ["a", "b"], level: 2 }, visits: 3,
  });

  // RETURNING rows are read by type too
  expect(created).toEqual({
    id: 1, title: "Party", active: true, day: new Date(2026, 11, 31), startsAt, details: { tags: ["a", "b"], level: 2 }, visits: 3,
  });

  const read = await events().selectQuery().where("id", 1).first();
  expect(read!.active).toBe(true);
  expect(read!.startsAt).toEqual(startsAt);
  expect(read!.details).toEqual({ tags: ["a", "b"], level: 2 });
});

test("booleans, nulls and defaults: where() on a boolean, a null JSON column, a default false", async () => {
  await createEvents();
  await events().create({ title: "On", active: true, details: null } as Event);
  await events().create({ title: "Off" } as Event);

  const off = await events().selectQuery().where("active", false).get();
  expect(off.map((event) => event.title)).toEqual(["Off"]);
  expect(off[0]!.active).toBe(false);
  expect(off[0]!.details).toBeNull();
  expect(off[0]!.startsAt).toBeNull();

  expect((await events().selectQuery().where("active", true).first())!.title).toBe("On");
});

test("an alias of a column keeps its type; an expression stays as SQLite gives it", async () => {
  await createEvents();
  await events().create({ title: "A", active: true, startsAt: new Date("2026-01-01T00:00:00Z") } as Event);

  const [aliased] = await DB.rawQuery<{ isOn: unknown; at: unknown; latest: unknown }>(
    "SELECT active AS is_on, starts_at AS at, MAX(starts_at) AS latest FROM events",
  );
  expect(aliased!.isOn).toBe(true);
  expect(aliased!.at).toEqual(new Date("2026-01-01T00:00:00Z"));
  // MAX(...) has no declared type: the text SQLite stored
  expect(aliased!.latest).toBe("2026-01-01T00:00:00.000Z");
});

test("a join with two columns of the same name reads the value it keeps by the last column's type", async () => {
  await DB.rawQuery("CREATE TABLE a (id INTEGER PRIMARY KEY, flag BOOLEAN)");
  await DB.rawQuery("CREATE TABLE b (id INTEGER PRIMARY KEY, flag TEXT)");
  await DB.rawQuery("INSERT INTO a (id, flag) VALUES (1, 1)");
  await DB.rawQuery("INSERT INTO b (id, flag) VALUES (1, '1')");

  expect(await DB.rawQuery("SELECT a.flag, b.flag FROM a JOIN b ON a.id = b.id")).toEqual([{ flag: "1" }]);
  expect(await DB.rawQuery("SELECT b.flag, a.flag FROM a JOIN b ON a.id = b.id")).toEqual([{ flag: true }]);
  // the ORM's join (SELECT *, a.*): every column of a is given twice
  await DB.rawQuery("ALTER TABLE b ADD COLUMN day DATE");
  await DB.rawQuery("UPDATE b SET day = '2026-01-02'");
  expect(await DB.rawQuery("SELECT *, a.* FROM a JOIN b ON a.id = b.id")).toEqual([{ id: 1, flag: true, day: new Date(2026, 0, 2) }]);
  // a -- comment at the end of the SQL doesn't stop the names from being read
  expect(await DB.rawQuery("SELECT *, a.* FROM a JOIN b ON a.id = b.id -- report")).toEqual([{ id: 1, flag: true, day: new Date(2026, 0, 2) }]);
});
