import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppKeyService } from "../src/database/lakes/tools/app-key.service";
import { KeyRing } from "../src/database/lakes/tools/column-encryption";
import { LakesCtlFacade } from "../src/database/lakes/lake.command";
import { LakesServiceProvider } from "../src/database/lakes/lakes.provider";
import { ConsoleLogger, setLakesLogger } from "../src/database/lakes/logger";

process.env.DB_DRIVER = "pgsql";

// every test writes in a folder of its own, never in the project's .env
const folders: string[] = [];
async function envFile(content?: string): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "lakes-key-"));
  folders.push(folder);
  const path = join(folder, ".env");
  if (content !== undefined) await writeFile(path, content);
  return path;
}

afterEach(async () => {
  setLakesLogger(new ConsoleLogger());
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

const KEY_LINE = /^APP_KEY="([A-Za-z0-9+/]{43}=)"$/m;

test("generate(): 32 random bytes, base64-encoded, that APP_KEY accepts", () => {
  const keys = new AppKeyService();
  const key = keys.generate();

  expect(Buffer.from(key, "base64")).toHaveLength(32);
  expect(key).not.toBe(keys.generate());
  expect(() => new KeyRing().cipherFor(key)).not.toThrow();
});

test("a missing .env is created with the key", async () => {
  const path = await envFile();
  const written = await new AppKeyService().writeToEnv({}, path);

  expect(written).toEqual({ path, created: true, replaced: false });
  expect(await readFile(path, "utf8")).toMatch(/^APP_KEY="[A-Za-z0-9+/]{43}="\n$/);
});

test("an empty APP_KEY is filled in place, and the other lines are kept", async () => {
  for (const empty of ['APP_KEY=""', "APP_KEY=", "APP_KEY=''", "APP_KEY=   # set me"]) {
    const path = await envFile(`DATABASE_URL="postgres://x"\n${empty}\nDB_DRIVER=pgsql\n`);
    const written = await new AppKeyService().writeToEnv({}, path);

    const content = await readFile(path, "utf8");
    expect(written.replaced).toBe(false);
    expect(content.split("\n")[0]).toBe('DATABASE_URL="postgres://x"');
    expect(content.split("\n")[1]).toMatch(KEY_LINE);
    expect(content.split("\n")[2]).toBe("DB_DRIVER=pgsql");
  }
});

test("without an APP_KEY line, one is added at the end", async () => {
  const path = await envFile("DB_DRIVER=pgsql");   // no newline at the end
  await new AppKeyService().writeToEnv({}, path);

  const lines = (await readFile(path, "utf8")).split("\n");
  expect(lines[0]).toBe("DB_DRIVER=pgsql");
  expect(lines[1]).toMatch(KEY_LINE);
  expect(lines[2]).toBe("");
});

test("an APP_KEY that is already set is kept, unless force replaces it", async () => {
  const current = Buffer.alloc(32, 7).toString("base64");
  const path = await envFile(`APP_KEY="${current}"   # production key\n`);

  await expect(new AppKeyService().writeToEnv({}, path)).rejects.toThrow(
    "LakesORM: APP_KEY is already set in " + path + ". A new key makes everything encrypted with the current one unreadable; "
    + "to replace it anyway, run the command again with --force",
  );
  expect(await readFile(path, "utf8")).toContain(current);

  const written = await new AppKeyService().writeToEnv({ force: true }, path);
  expect(written.replaced).toBe(true);
  const content = await readFile(path, "utf8");
  expect(content).not.toContain(current);
  expect(content).toMatch(KEY_LINE);
});

test("lakes key: -g writes the key without printing it, -s prints a new key and writes nothing", async () => {
  const lines: string[] = [];
  setLakesLogger({ info: (m) => lines.push(m), warn: (m) => lines.push(m), error: (m) => lines.push(m) });

  const path = await envFile("DB_DRIVER=pgsql\n");
  const keys = new AppKeyService();
  const writeHere = keys.writeToEnv.bind(keys);
  keys.writeToEnv = (options) => writeHere(options, path);
  const ctl = new LakesCtlFacade({} as any, {} as any, keys);

  await ctl.generateAppKey({});
  const key = KEY_LINE.exec(await readFile(path, "utf8"))![1]!;
  expect(lines).toEqual([`${path} updated with a new APP_KEY`]);
  expect(lines.join("\n")).not.toContain(key);

  lines.length = 0;
  await ctl.generateAppKey({ show: true });
  expect(Buffer.from(lines[0]!, "base64")).toHaveLength(32);
  expect(KEY_LINE.exec(await readFile(path, "utf8"))![1]).toBe(key);
});

test("the CLI facade from LakesServiceProvider can generate keys", () => {
  const ctl = new LakesServiceProvider().getLakesCtlOf();
  expect(typeof ctl.generateAppKey).toBe("function");
  expect((ctl as any).appKeyService).toBeInstanceOf(AppKeyService);
});
