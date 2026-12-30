// database-config.template.ts
//
// Writes the project's src/database/lakes/database-config.ts, next to ctl.ts (`bun run lakes database --config`).
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Injectable } from '../../../../container';
import { LakesError } from '../tools/lakes-error';
import { databaseConfigPath } from '../tools/files-location';
import type { DatabaseConfigStyle, DatabaseConfigWritten, DatabaseReplicasRemoved } from '../interfaces/database-config';

/**
 * Writes the project's src/database/lakes/database-config.ts (`lakes database -c`), lists the .env variables it
 * reads with the values a new .env gets, and removes its read replicas (`-c -r`).
 */
@Injectable()
export class DatabaseConfigTemplate {

  /** The settings of every database-config.ts, with the .env variable each reads and its value in a new .env. */
  static readonly SETTINGS: readonly [field: string, variable: string, value: string, comment: string][] = [
    ['driver', 'DB_DRIVER', 'pgsql', 'pgsql (PostgreSQL) or sqlite'],
    ['appKey', 'APP_KEY', '', 'encrypted columns and ids: bun run lakes key -g writes it in .env'],
    ['connectionLimit', 'CONNECTION_LIMIT', '15', 'connections each pool keeps open at most: 15 when not set'],
    ['connectionWaitTime', 'CONNECTION_WAIT_TIME', 'infinite', "seconds a query waits for a connection, or 'infinite' (when not set)"],
    ['sslMode', 'SSL_MODE', 'false', 'true: connections use SSL/TLS (certificate verified); false or not set: no SSL'],
    ['sslPath', 'SSL_PATH', '', 'the CA certificate (.pem or .crt file) to verify the server with; turns SSL on'],
  ];

  /** The settings of a SQLite project's database-config.ts (`-c --sqlite`): no SSL, no replicas. */
  static readonly SQLITE_SETTINGS: readonly [field: string, variable: string, value: string, comment: string][] = [
    ['driver', 'DB_DRIVER', 'sqlite', 'pgsql (PostgreSQL) or sqlite'],
    ['appKey', 'APP_KEY', '', 'encrypted columns and ids: bun run lakes key -g writes it in .env'],
    ['connectionLimit', 'CONNECTION_LIMIT', '15', 'transaction connections kept open at most: 15 when not set'],
    ['connectionWaitTime', 'CONNECTION_WAIT_TIME', '5', "seconds a write waits for a running transaction, or 'infinite': 5 when not set"],
  ];

  /** The SQLite file a new .env gets (DATABASE_URL=sqlite:<file>), next to database.json: the first migration makes it. */
  static readonly SQLITE_FILE = './src/database/data/database.sqlite';

  /** The DATABASE_URL a new .env gets for SQLite: sqlite:./src/database/data/database.sqlite. */
  static readonly SQLITE_URL = `sqlite:${DatabaseConfigTemplate.SQLITE_FILE}`;

  // the settings of the file of `style`
  private static settingsOf(style: DatabaseConfigStyle) {
    return style === 'sqlite' ? DatabaseConfigTemplate.SQLITE_SETTINGS : DatabaseConfigTemplate.SETTINGS;
  }

  /** The file of a sqlite: connection string (sqlite:./data/app.db -> ./data/app.db); undefined for another. */
  static sqliteFile(url: string | undefined): string | undefined {
    const file = url ? /^sqlite:(?:\/\/)?(.+)$/i.exec(url.trim())?.[1]?.trim() : undefined;
    return file || undefined;
  }

  /** The .env variables of read replicas: DB_READ_HOST, DB_READ_PORT_2..., DATABASE_READ_URL, DATABASE_READ_URL_2... */
  static isReplicaVariable(name: string): boolean {
    return /^(?:DB_READ_[A-Z0-9_]+|DATABASE_READ_URL(?:_[A-Z0-9_]+)?)$/.test(name);
  }

  /** The environment variables `source` reads: process.env.NAME and process.env['NAME']. */
  static envNames(source: string): string[] {
    const names = new Set<string>();
    for (const match of source.matchAll(/process\.env(?:\.([A-Za-z_][A-Za-z0-9_]*)|\[\s*['"`]([A-Za-z_][A-Za-z0-9_]*)['"`]\s*\])/g)) {
      names.add((match[1] ?? match[2])!);
    }
    return [...names];
  }

  /** The .env variables the file of `style` reads. */
  variables(style: DatabaseConfigStyle = 'host'): string[] {
    const settings = DatabaseConfigTemplate.settingsOf(style).map(([, variable]) => variable);
    if (style === 'sqlite') return [...settings, 'DATABASE_URL'];
    return style === 'url'
      ? [...settings, 'DATABASE_URL', 'DATABASE_READ_URL']
      : [...settings, 'DB_HOST', 'DB_PORT', 'DB_USERNAME', 'DB_PASSWORD', 'DB_DATABASE',
         'DB_READ_HOST', 'DB_READ_PORT', 'DB_READ_USERNAME', 'DB_READ_PASSWORD', 'DB_READ_DATABASE'];
  }

  /**
   * The variables `lakes database --config` adds to .env (only those it does not set), with their values:
   * DB_DRIVER=pgsql, an empty APP_KEY, CONNECTION_LIMIT=15, CONNECTION_WAIT_TIME=infinite, SSL_MODE=false, an empty SSL_PATH; the write
   * database filled from DATABASE_URL when it is set (its user name and password decoded); the replica
   * empty (port 5432). With every replica variable empty, all queries go to the write database.
   */
  envValues(
    style: DatabaseConfigStyle = 'host',
    databaseUrl: string | undefined = process.env.DATABASE_URL,
    options: { replicas?: boolean } = {},
  ): [string, string][] {
    const values = this.allEnvValues(style, databaseUrl);
    // --remove-replicas: no replica variables
    return options.replicas === false ? values.filter(([name]) => !DatabaseConfigTemplate.isReplicaVariable(name)) : values;
  }

  // every variable of the file of `style`, with the value a new .env gets
  private allEnvValues(style: DatabaseConfigStyle, databaseUrl: string | undefined): [string, string][] {
    const settings = DatabaseConfigTemplate.settingsOf(style).map(([, variable, value]): [string, string] => [variable, value]);
    // SQLite: a sqlite: DATABASE_URL is kept, else a file next to database.json
    if (style === 'sqlite') {
      const url = DatabaseConfigTemplate.sqliteFile(databaseUrl) ? databaseUrl!.trim() : DatabaseConfigTemplate.SQLITE_URL;
      return [...settings, ['DATABASE_URL', url]];
    }
    if (style === 'url') return [...settings, ['DATABASE_URL', databaseUrl ?? ''], ['DATABASE_READ_URL', '']];

    const write = DatabaseConfigTemplate.parts(databaseUrl);
    return [
      ...settings,
      ['DB_HOST', write.host], ['DB_PORT', write.port], ['DB_USERNAME', write.username],
      ['DB_PASSWORD', write.password], ['DB_DATABASE', write.database],
      ['DB_READ_HOST', ''], ['DB_READ_PORT', '5432'], ['DB_READ_USERNAME', ''],
      ['DB_READ_PASSWORD', ''], ['DB_READ_DATABASE', ''],
    ];
  }

  // host, port, user name, password and database of a postgres:// URL; empty ones (port 5432) when there is none
  private static parts(url: string | undefined): { host: string; port: string; username: string; password: string; database: string } {
    const empty = { host: '', port: '5432', username: '', password: '', database: '' };
    if (!url || !/^postgres(ql)?:\/\//i.test(url)) return empty;

    try {
      const parsed = new URL(url);
      const decode = (value: string) => { try { return decodeURIComponent(value); } catch { return value; } };
      return {
        host: parsed.hostname.replace(/^\[(.*)\]$/, '$1'),
        port: parsed.port || '5432',
        username: decode(parsed.username),
        password: decode(parsed.password),
        database: decode(parsed.pathname.replace(/^\//, '')),
      };
    } catch {
      return empty;
    }
  }

  /**
   * The content of database-config.ts: the write databases and the read replicas, given as `style`;
   * with `replicas: false` (--remove-replicas), an empty replicas list.
   */
  content(style: DatabaseConfigStyle = 'host', options: { replicas?: boolean } = {}): string {
    if (style === 'sqlite') return this.sqliteContent();
    const write = style === 'url'
      ? `    { url: process.env.DATABASE_URL },`
      : `    {
      host: process.env.DB_HOST,
      port: process.env.DB_PORT,          // 5432 when it is not set
      username: process.env.DB_USERNAME,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_DATABASE,
    },`;

    const replica = style === 'url'
      ? `    { url: process.env.DATABASE_READ_URL },`
      : `    {
      host: process.env.DB_READ_HOST,
      port: process.env.DB_READ_PORT,     // 5432 when it is not set
      username: process.env.DB_READ_USERNAME,
      password: process.env.DB_READ_PASSWORD,
      database: process.env.DB_READ_DATABASE,
    },`;

    const another = style === 'url'
      ? `{ url: process.env.DATABASE_READ_URL_2 }`
      : `{ host: process.env.DB_READ_HOST_2, port: process.env.DB_READ_PORT_2, username: ..., password: ..., database: ... }`;

    const width = Math.max(...DatabaseConfigTemplate.SETTINGS.map(([field, variable]) => `${field}: process.env.${variable},`.length));
    const settings = DatabaseConfigTemplate.SETTINGS
      .map(([field, variable, , comment]) => `  ${`${field}: process.env.${variable},`.padEnd(width)}  // ${comment}`)
      .join('\n');

    const replicas = options.replicas === false
      ? `  // The read replicas: SELECT queries go to them first, and to the write database when they are busy. None: every query goes to the write
  // database. Add one as ${another}.
  replicas: [],`
      : `  // The read replicas: SELECT queries go to them first, and to the write database only when they are all
  // busy. A replica whose variables are empty is left out: with none left, every query goes to the write database.
  replicas: [
${replica}
    // ${another},
  ],`;

    const command = `bun run lakes database --config${style === 'url' ? ' --url' : ''}${options.replicas === false ? ' --remove-replicas' : ''}`;
    return `// database-config.ts: written by \`${command}\`
//
// LakesPool loads this file by itself the first time it needs a setting (once per process: restart
// the application after changing .env). A setting left empty takes its default; DB_DRIVER has none.
// Each database is { host, port, username, password, database }, or { url: 'postgres://user:password@host:5432/database' }.
import { defineDatabaseConfig } from "lakesorm";

export default defineDatabaseConfig({
${settings}

  // The primary database: inserts, updates, deletes, schema changes, migrations, DB.rawQuery() and every
  // query inside a transaction run on the first one. When it can't be reached, the next queries go to
  // the next one (a standby promoted to primary). Empty: DATABASE_URL from .env.
  writes: [
${write}
  ],

${replicas}

  // Sticky reads: a replica receives each write a little later, so LakesPool sends every read made
  // within stickySeconds of a write to the write database, by itself. false: reads always go to the
  // replicas. .usePrimary() sends any single read to the write database.
  sticky: true,
  stickySeconds: 10,
});
`;
  }

  // database-config.ts of a SQLite project: one file, no replicas, no SSL
  private sqliteContent(): string {
    const width = Math.max(...DatabaseConfigTemplate.SQLITE_SETTINGS.map(([field, variable]) => `${field}: process.env.${variable},`.length));
    const settings = DatabaseConfigTemplate.SQLITE_SETTINGS
      .map(([field, variable, , comment]) => `  ${`${field}: process.env.${variable},`.padEnd(width)}  // ${comment}`)
      .join('\n');

    return `// database-config.ts: written by \`bun run lakes database --config --sqlite\`
//
// LakesPool loads this file by itself the first time it needs a setting (once per process: restart
// the application after changing .env). A setting left empty takes its default; DB_DRIVER has none.
import { defineDatabaseConfig } from "lakesorm";

export default defineDatabaseConfig({
${settings}

  // The SQLite database: DATABASE_URL=sqlite:<file>, relative to the project's folder (its folder must
  // exist; the first migration makes the file), or sqlite::memory:. Every query runs on it; a write waits
  // while another one's transaction runs.
  writes: [
    { url: process.env.DATABASE_URL },
  ],
});
`;
  }

  /**
   * Writes database-config.ts. A file that is already there is kept unless `force` is given: it may
   * hold the project's own settings.
   */
  async writeConfig(
    options: { force?: boolean; style?: DatabaseConfigStyle; replicas?: boolean } = {},
    file: string = databaseConfigPath,
  ): Promise<DatabaseConfigWritten> {
    await mkdir(path.dirname(file), { recursive: true });
    const replaced = Boolean(options.force) && await Bun.file(file).exists();

    try {
      // 'wx': fails when the file exists, so a file made meanwhile is not overwritten either
      await writeFile(file, this.content(options.style, { replicas: options.replicas }), { encoding: 'utf8', flag: options.force ? 'w' : 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new LakesError(
          `LakesORM: ${file} already exists. Edit it to change the databases, or run the command again with --force to replace it`
        );
      }
      throw new LakesError(`LakesORM: could not write ${file}: ${(error as Error).message}`, { cause: error });
    }

    return { path: file, replaced };
  }

  /**
   * `--remove-replicas` on a database-config.ts that is there: empties its `replicas` list and keeps
   * the rest of the file as it is (it may hold the project's own settings). Says which environment
   * variables the removed replicas read and the rest of the file does not, so they can leave .env.
   * No file: nothing changed (`found: false`). A `replicas` that is not a list written in the file
   * (a variable, a function call) is a LakesError: the file must then be edited by hand.
   */
  async removeReplicas(file: string = databaseConfigPath): Promise<DatabaseReplicasRemoved> {
    const source = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw new LakesError(`LakesORM: could not read ${file}: ${error.message}`, { cause: error });
    });
    if (source === null) return { path: file, found: false, removed: false, variables: [], used: [] };

    const list = DatabaseConfigTemplate.replicasList(source, file);
    if (!list) {
      return { path: file, found: true, removed: false, variables: [], used: DatabaseConfigTemplate.envNames(source) };
    }

    const block = source.slice(list.start, list.end);
    const edited = source.slice(0, list.start) + '[]' + source.slice(list.end);
    const used = DatabaseConfigTemplate.envNames(edited);
    const variables = DatabaseConfigTemplate.envNames(block).filter((name) => !used.includes(name));
    const removed = block.slice(1, -1).trim() !== '';

    if (removed) {
      try {
        await writeFile(file, edited, 'utf8');
      } catch (error) {
        throw new LakesError(`LakesORM: could not write ${file}: ${(error as Error).message}`, { cause: error });
      }
    }
    return { path: file, found: true, removed, variables, used };
  }

  /**
   * Where the list of `replicas: [...]` is in `source` (from its [ to after its ]), outside comments
   * and strings; null when there is no `replicas` property.
   */
  private static replicasList(source: string, file: string): { start: number; end: number } | null {
    const identifier = /[A-Za-z0-9_$]/;

    // the index after the comment or string that starts at i, or i when none starts there
    const skip = (i: number): number => {
      if (source.startsWith('//', i)) {
        const end = source.indexOf('\n', i);
        return end === -1 ? source.length : end;
      }
      if (source.startsWith('/*', i)) {
        const end = source.indexOf('*/', i + 2);
        return end === -1 ? source.length : end + 2;
      }
      const mark = source[i];
      if (mark === '"' || mark === "'" || mark === '`') {
        let j = i + 1;
        while (j < source.length && source[j] !== mark) j += source[j] === '\\' ? 2 : 1;
        return j + 1;
      }
      return i;
    };
    // the index of the next character that is neither a space nor in a comment
    const next = (i: number): number => {
      for (;;) {
        while (i < source.length && /\s/.test(source[i]!)) i++;
        const after = source.startsWith('//', i) || source.startsWith('/*', i) ? skip(i) : i;
        if (after === i) return i;
        i = after;
      }
    };

    let i = 0;
    while (i < source.length) {
      const after = skip(i);
      let key: number | null = null;  // the index after a `replicas` key
      if (after !== i) {
        // a comment, or a string: only the string 'replicas' can be the key
        if (source[i] !== '/' && source.slice(i + 1, after - 1) === 'replicas') key = after;
        else { i = after; continue; }
      } else if (source.startsWith('replicas', i) && !identifier.test(source[i - 1] ?? '') && !identifier.test(source[i + 8] ?? '')) {
        key = i + 8;
      }

      if (key === null) { i++; continue; }
      const colon = next(key);
      if (source[colon] !== ':') { i = key; continue; }

      const start = next(colon + 1);
      if (source[start] !== '[') {
        throw new LakesError(
          `LakesORM: the replicas of ${file} are not a list written in the file: set them to [] by hand and remove their variables from .env`
        );
      }

      // the ] that closes it
      let depth = 0;
      for (let j = start; j < source.length;) {
        const end = skip(j);
        if (end !== j) { j = end; continue; }
        if (source[j] === '[') depth++;
        else if (source[j] === ']' && --depth === 0) return { start, end: j + 1 };
        j++;
      }
      throw new LakesError(`LakesORM: the replicas list of ${file} is not closed: fix the file, then run the command again`);
    }
    return null;
  }
}
