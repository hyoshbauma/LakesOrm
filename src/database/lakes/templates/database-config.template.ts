// database-config.template.ts
//
// Writes the project's src/database/lakes/database-config.ts, next to ctl.ts (`bun run lakes database --config`).
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Injectable } from '../../../../container';
import { LakesError } from '../tools/lakes-error';
import { databaseConfigPath } from '../tools/files-location';
import type { DatabaseConfigStyle, DatabaseConfigWritten } from '../interfaces/database-config';

@Injectable()
export class DatabaseConfigTemplate {

  /** The settings of every database-config.ts, with the .env variable each reads and its value in a new .env. */
  static readonly SETTINGS: readonly [field: string, variable: string, value: string, comment: string][] = [
    ['driver', 'DB_DRIVER', 'pgsql', 'pgsql, the only driver supported'],
    ['appKey', 'APP_KEY', '', 'encrypted columns and ids: bun run lakes key -g writes it in .env'],
    ['connectionLimit', 'CONNECTION_LIMIT', '10', 'connections each pool keeps open at most: 10 when not set'],
    ['connectionWaitTime', 'CONNECTION_WAIT_TIME', 'infinite', "seconds a query waits for a connection, or 'infinite' (when not set)"],
  ];

  /** The .env variables the file of `style` reads. */
  variables(style: DatabaseConfigStyle = 'host'): string[] {
    const settings = DatabaseConfigTemplate.SETTINGS.map(([, variable]) => variable);
    return style === 'url'
      ? [...settings, 'DATABASE_URL', 'DATABASE_READ_URL']
      : [...settings, 'DB_HOST', 'DB_PORT', 'DB_USERNAME', 'DB_PASSWORD', 'DB_DATABASE',
         'DB_READ_HOST', 'DB_READ_PORT', 'DB_READ_USERNAME', 'DB_READ_PASSWORD', 'DB_READ_DATABASE'];
  }

  /**
   * The variables `lakes database --config` adds to .env (only those it does not set), with their values:
   * DB_DRIVER=pgsql, an empty APP_KEY, CONNECTION_LIMIT=10, CONNECTION_WAIT_TIME=infinite; the write
   * database filled from DATABASE_URL when it is set (its user name and password decoded); the replica
   * empty (port 5432). With every replica variable empty, all queries go to the write database.
   */
  envValues(style: DatabaseConfigStyle = 'host', databaseUrl: string | undefined = process.env.DATABASE_URL): [string, string][] {
    const settings = DatabaseConfigTemplate.SETTINGS.map(([, variable, value]): [string, string] => [variable, value]);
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

  /** The content of database-config.ts: the write databases and the read replicas, given as `style`. */
  content(style: DatabaseConfigStyle = 'host'): string {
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

    return `// database-config.ts: written by \`bun run lakes database --config${style === 'url' ? ' --url' : ''}\`
//
// LakesPool loads this file by itself the first time it needs a setting (once per process: restart
// the application after changing .env). A setting left empty takes its default; DB_DRIVER has none.
// Each database is { host, port, username, password, database }, or { url: 'postgres://user:password@host:5432/database' }.
import { defineDatabaseConfig } from "@blm/lakesorm";

export default defineDatabaseConfig({
${settings}

  // The primary database: inserts, updates, deletes, schema changes, migrations, DB.rawQuery() and every
  // query inside a transaction run on the first one. When it can't be reached, the next queries go to
  // the next one (a standby promoted to primary). Empty: DATABASE_URL from .env.
  writes: [
${write}
  ],

  // The read replicas: SELECT queries are sent to them in turn. A replica whose variables are empty is
  // left out: with none left, every query goes to the write database.
  replicas: [
${replica}
    // ${another},
  ],

  // Sticky sessions: a read that follows a write goes to the write database, so it sees that write
  // (a replica receives it a little later). Wrap each request in DB.sticky(() => ...): after a write,
  // the rest of that request reads from the write database. Outside DB.sticky(), the reads made
  // within stickySeconds of a write do. .usePrimary() sends any single read to the write database.
  sticky: true,
  stickySeconds: 1,
});
`;
  }

  /**
   * Writes database-config.ts. A file that is already there is kept unless `force` is given: it may
   * hold the project's own settings.
   */
  async writeConfig(
    options: { force?: boolean; style?: DatabaseConfigStyle } = {},
    file: string = databaseConfigPath,
  ): Promise<DatabaseConfigWritten> {
    await mkdir(path.dirname(file), { recursive: true });
    const replaced = Boolean(options.force) && await Bun.file(file).exists();

    try {
      // 'wx': fails when the file exists, so a file made meanwhile is not overwritten either
      await writeFile(file, this.content(options.style), { encoding: 'utf8', flag: options.force ? 'w' : 'wx' });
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
}
