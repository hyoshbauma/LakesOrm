import * as path from 'path';
import { readdir, unlink } from 'node:fs/promises';
import { Injectable } from '../../../../container';
import type { TableSchema } from '../interfaces/structure';
import type { SeedFile } from '../interfaces/seed';
import { naming } from '../hydrator/lakes-naming';
import { lakesSeedPath } from '../tools/files-location';
import { LakesError } from '../tools/lakes-error';
import { lakesLogger } from '../tools/lakes-logger';
import { ToolLakesService } from '../tools/tools.service';

/**
 * The seed files of the project (`lakes seed -c` / `-d`): `src/database/lakes/seed/<timestamp>_<name>.ts`,
 * each a class Seed extends AbstractSeed whose run() the user fills in.
 */
@Injectable()
export class SeedTemplate {
  // the project's seed folder (relative to the working directory); tests point it elsewhere
  private seedsPath = lakesSeedPath;

  /** @param toolService the timestamps of file names */
  constructor(private readonly toolService: ToolLakesService = new ToolLakesService()) {}

  /** The name a seed is written and recorded under: kebab-case (demoUsers, demo_users -> demo-users). */
  static seedName(name: string): string {
    const trimmed = name.trim();
    // the name becomes a file name and the seed's key: letters, digits, _ and - only
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(trimmed)) {
      throw new LakesError(`"${name}" is not a valid seed name: start with a letter, then use letters, digits, _ or - (roles, demo-users)`);
    }
    return naming.toFileName(trimmed.replace(/^[A-Z]/, (letter) => letter.toLowerCase())).replace(/_/g, '-').replace(/-+/g, '-');
  }

  /** The seed files there are, in file-name order. */
  async files(): Promise<SeedFile[]> {
    const absolute = path.resolve(process.cwd(), this.seedsPath);
    const files = await readdir(absolute).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [] as string[];
      throw error;
    });

    return files
      .filter((file) => file.endsWith('.ts') || file.endsWith('.js'))
      .sort()
      .map((file) => {
        const base = path.basename(file, path.extname(file));
        // 2026_12_31_101500_roles: the time is the digits and _ before the name, which starts with a letter
        const match = /^([\d_]*\d)_([A-Za-z].*)$/.exec(base);
        return { file, path: path.join(absolute, file), timestamp: match?.[1] ?? '', name: match?.[2] ?? base };
      });
  }

  /**
   * `seed -c <name>`: writes `<timestamp>_<name>.ts` with an empty run(); with `table` (from database.json),
   * run() inserts into its model. A seed of the same name is a `LakesError`. Returns the file name.
   */
  async createFile(name: string, table?: TableSchema): Promise<string> {
    const seedName = SeedTemplate.seedName(name);
    const existing = await this.files();

    const same = existing.find((file) => file.name === seedName);
    if (same) throw new LakesError(`a seed named ${seedName} is already there: ${same.file}`);

    // seeds run in the order of their times: two seeds made in the same second wait for the next one
    const used = new Set(existing.map((file) => file.timestamp));
    let timestamp = this.toolService.migrationTimestamp();
    while (used.has(timestamp)) {
      await Bun.sleep(200);
      timestamp = this.toolService.migrationTimestamp();
    }

    const fileName = `${timestamp}_${seedName}.ts`;
    const filePath = `${this.seedsPath}/${fileName}`;

    try {
      await Bun.write(filePath, SeedTemplate.content(seedName, timestamp.replaceAll('_', ''), table));
    } catch (error) {
      throw new LakesError(`could not write ${filePath}: ${(error as Error).message}`, { cause: error });
    }

    lakesLogger().info(` - seed ${seedName} created: ${filePath}`);
    return fileName;
  }

  /**
   * `seed -d <name>`: deletes the seed file of that name (or file name). Its record in schema_seeds and the
   * rows it wrote stay. Returns the file name.
   */
  async deleteFile(name: string): Promise<string> {
    const wanted = name.trim();
    const files = await this.files();
    const found = files.find((file) =>
      file.file === wanted || path.basename(file.file, path.extname(file.file)) === wanted || file.name === wanted
      || (/^[A-Za-z][A-Za-z0-9_-]*$/.test(wanted) && file.name === SeedTemplate.seedName(wanted)));

    if (!found) {
      const known = files.map((file) => file.name).join(', ') || 'none';
      throw new LakesError(`no seed named ${wanted} in ${this.seedsPath} (seeds: ${known})`);
    }

    try {
      await unlink(found.path);
    } catch (error) {
      throw new LakesError(`could not delete ${this.seedsPath}/${found.file}: ${(error as Error).message}`, { cause: error });
    }

    lakesLogger().info(` - seed ${found.file} deleted; the rows it wrote stay in the database`);
    return found.file;
  }

  // the SQL table a seed's name suggests, for the example of a seed without -t: demo-users -> demo_users
  private static tableOf(seedName: string): string {
    return naming.toTableName(seedName.replace(/-([a-z0-9])/g, (_match, letter: string) => letter.toUpperCase()));
  }

  /** The source of a new seed file. */
  static content(seedName: string, timestamp: string, table?: TableSchema): string {
    const model = table ? `${table.class}Table` : undefined;
    const imports = model
      ? `import { AbstractSeed } from "lakesorm";\nimport { ${model} } from "../tables/${naming.toFileName(table!.name)}";`
      : `import { AbstractSeed } from "lakesorm";`;
    const body = model
      ? `    await new ${model}().insert([\n      // { ... },\n    ]);`
      : `    // with a model (import { UserTable } from "../tables/user"): await new UserTable().insert([{ ... }]);\n`
        + `    // with a table that has none (import { DB } from "lakesorm"): await DB.table('${SeedTemplate.tableOf(seedName)}').insert([{ ... }]);`;

    return `
${imports}

export class Seed extends AbstractSeed {

  protected name = '${seedName}';

  protected timestamp = ${timestamp};

  // true: it also runs where LAKES_ENV=production (data every environment needs); false: sample data, skipped there
  public production = false;

  // Write the seed's rows here. \`bun run lakes seed -r\` runs it once, in a transaction of its own:
  // if it throws, its rows are rolled back. Many rows: await this.insertInChunks(model, rows).
  public async run(): Promise<void> {
${body}
  }
}
`;
  }
}
