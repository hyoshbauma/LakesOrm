import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { LakesPool } from "../src/database/lakes/pools/lakes-pool";
import { LakesPoolCheckCtl } from "../src/database/lakes/ctl/lakes-pool-check";
import { LakesCtlService } from "../src/database/lakes/ctl/lakes-ctl.service";
import { DatabaseConfigTemplate } from "../src/database/lakes/templates/database-config.template";
import { EnvTemplate } from "../src/database/lakes/templates/env.template";
import { DB } from "../src/database/lakes/models/table";
import { setLakesLogger } from "../src/database/lakes/tools/lakes-logger";
import { lakesOrmCtl } from "../src/database/ctl";

// lakes database -c --sqlite and lakes database -k with DB_DRIVER=sqlite, on files of a temporary folder
const folder = mkdtempSync(path.join(tmpdir(), "lakesorm-sqlite-cli-"));
const KEY = Buffer.alloc(32, 7).toString("base64");
const saved = { ...process.env };
let lines: string[];
let file = 0;

beforeAll(() => {
  // the fake pools other test files left (DB.disconnect() would try to end them)
  (LakesPool as unknown as { pools: Map<unknown, unknown> }).pools.clear();
});
beforeEach(() => {
  lines = [];
  const log = (message: string) => { lines.push(message); };
  setLakesLogger({ info: log, warn: log, error: log });
  process.env.DB_DRIVER = "sqlite";
  process.env.APP_KEY = KEY;
  for (const name of ["CONNECTION_LIMIT", "CONNECTION_WAIT_TIME", "SSL_MODE", "SSL_PATH", "DATABASE_URL"]) delete process.env[name];
});
afterEach(async () => {
  await DB.disconnect();
  process.env = { ...saved };
  LakesPool.resetDatabaseConfig();
  setLakesLogger(null);
});

const newFile = () => path.join(folder, `check-${++file}.db`);
const useFile = (database: string, more: Record<string, unknown> = {}) =>
  LakesPool.useDatabaseConfig({ driver: "sqlite", writes: [{ file: database }], ...more });

// ---- database -c --sqlite ----

test("the SQLite database-config.ts gives one file, no replicas and no SSL, and loads as the application loads it", async () => {
  const content = new DatabaseConfigTemplate().content("sqlite");
  expect(content).toContain("writes: [\n    { url: process.env.DATABASE_URL },\n  ],");
  expect(content).not.toContain("DB_FILE");
  expect(content).toContain("driver: process.env.DB_DRIVER,");
  expect(content).toContain("connectionWaitTime: process.env.CONNECTION_WAIT_TIME,");
  expect(content).not.toContain("replicas");
  expect(content).not.toContain("sslMode");
  expect(content).toContain('import { defineDatabaseConfig } from "lakesorm";');

  // the file as the project gets it, with the library from source instead of the package
  const config = path.join(folder, `database-config-${++file}.ts`);
  const library = path.resolve(import.meta.dir, "../src/database/lakes/pools/lakes-pool.ts");
  writeFileSync(config, content.replace('from "lakesorm"', `from ${JSON.stringify(library)}`));
  process.env.DATABASE_URL = "sqlite::memory:";
  LakesPool.loadDatabaseConfig(config);

  expect(LakesPool.driver()).toBe("sqlite");
  expect(await DB.rawQuery("SELECT sqlite_version() AS version")).toHaveLength(1);
});

test("the SQLite .env values: DB_DRIVER=sqlite, and DATABASE_URL: a sqlite: one kept, else a file next to database.json", () => {
  const template = new DatabaseConfigTemplate();
  expect(template.variables("sqlite")).toEqual(["DB_DRIVER", "APP_KEY", "CONNECTION_LIMIT", "CONNECTION_WAIT_TIME", "DATABASE_URL"]);
  expect(template.envValues("sqlite", undefined)).toEqual([
    ["DB_DRIVER", "sqlite"], ["APP_KEY", ""], ["CONNECTION_LIMIT", "15"], ["CONNECTION_WAIT_TIME", "5"],
    ["DATABASE_URL", "sqlite:./src/database/data/database.sqlite"],
  ]);
  expect(template.envValues("sqlite", "sqlite:./data/app.db").at(-1)).toEqual(["DATABASE_URL", "sqlite:./data/app.db"]);
  expect(template.envValues("sqlite", "postgres://u@h/db").at(-1)).toEqual(["DATABASE_URL", "sqlite:./src/database/data/database.sqlite"]);
  expect(DatabaseConfigTemplate.sqliteFile("postgres://u@h/db")).toBeUndefined();
});

// a LakesCtlService whose files are fakes: what it writes, the variables it adds (`kept` are already set)
function configCtl(kept: string[] = []) {
  const written: unknown[] = [];
  const asked: string[][] = [];
  const template = Object.assign(new DatabaseConfigTemplate(), {
    writeConfig: async (options: unknown) => { written.push(options); return { path: "./src/database/lakes/database-config.ts", replaced: false }; },
  });
  const env = Object.assign(new EnvTemplate(), {
    addMissing: async (variables: [string, string][]) => {
      asked.push(variables.map(([name]) => name));
      const added = variables.map(([name]) => name).filter((name) => !kept.includes(name));
      return { path: ".env", created: false, added, kept: kept.filter((name) => variables.some(([variable]) => variable === name)) };
    },
  });
  return { ctl: new LakesCtlService({} as any, {} as any, undefined, template, env), written, asked };
}

test("database -c --sqlite writes the SQLite file, adds its variables to .env and makes the folder of DATABASE_URL's file", async () => {
  const { ctl, written, asked } = configCtl(["DATABASE_URL"]);
  const database = path.join(folder, "made-by-config", "app.db");
  process.env.DATABASE_URL = `sqlite:${database}`;
  delete process.env.DB_DRIVER;

  await ctl.createDatabaseConfig({ config: true, sqlite: true });

  expect(written).toEqual([{ force: false, style: "sqlite" }]);
  expect(asked).toEqual([["DB_DRIVER", "APP_KEY", "CONNECTION_LIMIT", "CONNECTION_WAIT_TIME", "DATABASE_URL"]]);
  expect(lines).toContain(".env updated: added DB_DRIVER, APP_KEY, CONNECTION_LIMIT, CONNECTION_WAIT_TIME");
  expect(lines).toContain(".env: kept DATABASE_URL, already set");
  expect(existsSync(path.dirname(database))).toBe(true);
  // the file's path is printed nowhere: only the variables' names
  expect(lines.join(" ")).not.toContain(database);
});

test("database -c is the SQLite one when .env says DB_DRIVER=sqlite; a DB_DRIVER kept with another driver is a warning", async () => {
  const sqlite = configCtl(["DATABASE_URL"]);
  process.env.DATABASE_URL = `sqlite:${path.join(folder, "auto", "app.db")}`;
  await sqlite.ctl.createDatabaseConfig({ config: true });
  expect(sqlite.written).toEqual([{ force: false, style: "sqlite" }]);

  lines.length = 0;
  const pgsql = configCtl(["DB_DRIVER", "DATABASE_URL"]);
  process.env.DB_DRIVER = "pgsql";
  await pgsql.ctl.createDatabaseConfig({ config: true, sqlite: true, force: true });
  expect(pgsql.written).toEqual([{ force: true, style: "sqlite" }]);
  expect(lines).toContain("LakesORM: DB_DRIVER is 'pgsql' in .env: set DB_DRIVER=sqlite to use the SQLite file");
});

test("database -c --sqlite with a DATABASE_URL kept that is not a SQLite file: a warning that says what to set", async () => {
  const { ctl } = configCtl(["DATABASE_URL"]);
  process.env.DATABASE_URL = "postgres://u:secret@localhost:5432/shop";
  await ctl.createDatabaseConfig({ config: true, sqlite: true });
  expect(lines).toContain(
    "LakesORM: DATABASE_URL in .env is not a SQLite file: set DATABASE_URL=sqlite:./src/database/data/database.sqlite. Until then, every query fails with a ConfigurationError"
  );
  expect(lines.join(" ")).not.toContain("secret");
});

test("database -c --sqlite refuses --url and --remove-replicas; database -i is refused on SQLite", async () => {
  const argv = process.argv;
  const { spyOn } = await import("bun:test");
  const exitSpy = spyOn(process, "exit").mockImplementation((() => undefined) as never);
  const stderr = spyOn(process.stderr, "write").mockImplementation(((text: string) => { lines.push(String(text)); return true; }) as never);
  const facade = { createDatabaseConfig: async () => { throw new Error("not called"); } };
  try {
    process.argv = ["bun", "lakes", "database", "-c", "--sqlite", "--url"];
    lakesOrmCtl(facade as any);
    await Bun.sleep(20);
    expect(lines.join("")).toContain("--sqlite writes one SQLite file: it takes no --url and has no replicas to remove");
  } finally {
    process.argv = argv;
    exitSpy.mockRestore();
    stderr.mockRestore();
  }

  const { ctl } = configCtl();
  await expect(ctl.importDatabase()).rejects.toThrow("importing a SQLite database is not supported yet");
});

test("database -c with --url or --remove-replicas is refused when .env says the project uses SQLite", async () => {
  const { ctl, written } = configCtl(["DATABASE_URL"]);
  process.env.DB_DRIVER = "sqlite";
  await expect(ctl.createDatabaseConfig({ config: true, removeReplicas: true }))
    .rejects.toThrow("this project uses SQLite (DB_DRIVER=sqlite or a sqlite: DATABASE_URL in .env): its config is one file, with no --url and no replicas to remove");
  delete process.env.DB_DRIVER;
  process.env.DATABASE_URL = `sqlite:${path.join(folder, "refused", "app.db")}`;
  await expect(ctl.createDatabaseConfig({ config: true, url: true })).rejects.toThrow("this project uses SQLite");
  expect(written).toEqual([]);
});

// ---- database -k ----

test("database -k on a SQLite file: the driver, the wait time of writes, the file's version and journal", async () => {
  const database = newFile();
  useFile(database);
  // the application opened it once: the file is there, in WAL mode
  await DB.rawQuery("CREATE TABLE t (id INTEGER)");
  await DB.disconnect();

  const results = await new LakesPoolCheckCtl().run();
  const line = (item: string) => results.find((result) => result.item.startsWith(item));

  expect(line("DB_DRIVER")).toMatchObject({ status: "success", message: "sqlite (SQLite, through Bun)" });
  expect(line("CONNECTION_LIMIT")?.message).toBe("15 transaction connections kept open at most");
  expect(line("CONNECTION_WAIT_TIME")?.message).toBe("a write waits at most 5 s for a running transaction");
  expect(line("write database 1")).toMatchObject({ status: "success" });
  expect(line("write database 1")?.message).toMatch(/^SQLite 3\.\d+\.\d+, wal journal, \d+ ms; takes the reads and the writes$/);
  // no PostgreSQL lines
  expect(results.some((result) => /SSL|sticky|replicas/.test(result.item))).toBe(false);
});

test("database -k never makes the file: one not there yet is made by the first migration", async () => {
  const database = newFile();
  useFile(database);

  const results = await new LakesPoolCheckCtl().run();
  expect(results.find((result) => result.item.startsWith("write database 1"))).toMatchObject({
    status: "success", message: "not there yet: the first migration (bun run lakes migrate -u) makes it",
  });
  expect(existsSync(database)).toBe(false);
});

test("database -k fails on a folder that isn't there, on SSL, on replicas and on a file that isn't a database", async () => {
  useFile(path.join(folder, "no-such-folder", "app.db"), { sslMode: "true", replicas: [{ file: newFile() }] });
  await expect(new LakesPoolCheckCtl().run()).rejects.toThrow("problem(s) found");
  const report = lines.join("\n");
  expect(report).toContain("does not exist: create it (the first migration then makes the file)");
  expect(report).toContain("❌ FAIL   SSL_MODE: SSL_MODE and SSL_PATH are for a PostgreSQL server; a SQLite database is a local file: remove them");
  expect(report).toContain("❌ FAIL   replicas:");

  lines.length = 0;
  const notDatabase = newFile();
  writeFileSync(notDatabase, "this is not a database, only some text that is long enough to have a header....................");
  useFile(notDatabase);
  await expect(new LakesPoolCheckCtl().run()).rejects.toThrow("problem(s) found");
  expect(lines.join("\n")).toContain("the file is not a SQLite database");
});

test("database -k warns that a database in memory starts empty in every process", async () => {
  useFile(":memory:");
  const results = await new LakesPoolCheckCtl().run();
  expect(results.find((result) => result.item.startsWith("write database 1"))?.status).toBe("warn");
  expect(lines.join("\n")).toContain("each process starts with a new, empty database");
});

test("database -k without database-config.ts checks the sqlite: DATABASE_URL", async () => {
  const sub = path.join(folder, `url-${++file}`);
  mkdirSync(sub);
  process.env.DATABASE_URL = `sqlite:${path.join(sub, "app.db")}`;
  LakesPool.useDatabaseConfig(null);

  const results = await new LakesPoolCheckCtl().run();
  expect(results.find((result) => result.item.startsWith("DATABASE_URL"))).toMatchObject({ status: "success" });
});
