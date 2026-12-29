// lakes-pool-check.ts
//
// `bun run lakes database --check`: goes through the settings the project gives LakesORM (database-config.ts
// or DATABASE_URL, DB_DRIVER, CONNECTION_LIMIT, CONNECTION_WAIT_TIME, SSL_MODE, SSL_PATH, APP_KEY) and connects once to every
// database (each write database, standbys included, and each replica), then prints one line per item: ✅ SUCCESS, ⚠️ WARN (it
// works, look at it) or ❌ FAIL (with what to fix). Every setting is read by LakesPool and every connection goes through a
// LakesPool, as the application's queries do. Nothing is written; a password is never printed.

import type { LakesResult } from '../interfaces/driver';
import { Injectable } from '../../../../container';
import { LakesPool } from '../pools/lakes-pool';
import { SQLITE_MEMORY, SqlitePool, inspectSqlite } from '../pools/sqlite-pool';
import { PostgresPool } from '../pools/postgres-pool';
import { accessSync, constants, existsSync } from 'node:fs';
import path from 'node:path';
import { LakesCrypto } from '../tools/lakes-crypto';
import { ConfigurationError, describeDatabase, toLakesOrmError } from '../tools/lakes-error';
import { lakesLogger } from '../tools/lakes-logger';
import { databaseConfigPath } from '../tools/files-location';
import type { CheckResult, CheckStatus, DatabaseProbe, ProbeDatabase } from '../interfaces/check';

/**
 * Connects to `url` through a LakesPool, reads what the check needs and ends the pool. The pool is opened
 * as the application's would be (LakesPool.open(): CONNECTION_LIMIT, keep-alive, URL check), but waits at
 * most `waitSeconds` for a connection and is not the shared one, so ending it leaves the application's pools alone.
 */
export const probeDatabase: ProbeDatabase = async (url, waitSeconds) => {
  const started = Date.now();
  if (LakesPool.driver() === 'sqlite') return probeSqlite(url, started);
  const pool = LakesPool.open(url, LakesPool.driver() || 'pgsql', { waitTime: waitSeconds });
  try {
    // connectClient() turns a driver failure into a ConnectionError, as for a query
    const client = await LakesPool.connection().connectClient(pool);
    let rows;
    try {
      ({ rows } = await client.query(
      `SELECT current_database() AS database, current_user AS "user", pg_is_in_recovery() AS "readOnly",
              current_setting('server_version') AS version, current_setting('max_connections')::int AS "maxConnections"`
      ) as LakesResult);
    } finally {
      LakesPool.release(client);
    }
    const row = rows[0];
    // server_version can carry the build: "17.2 (Debian 17.2-1.pgdg120+1)"
    return { ...row, version: String(row.version).split(" ")[0], ms: Date.now() - started } as DatabaseProbe;
  } finally {
    await pool.end().catch(() => undefined);
  }
};

// SQLite: the file is read (read-only: the check never makes or changes it), and whether it and its folder
// can be written (WAL writes its -wal and -shm files next to it). A file not there yet is made by the first
// migration; a folder that isn't there is a ConfigurationError.
function probeSqlite(url: string, started: number): DatabaseProbe {
  const file = SqlitePool.fileOf(url);
  const base = { driver: 'sqlite' as const, database: file, user: '', maxConnections: Number.POSITIVE_INFINITY };
  if (file === SQLITE_MEMORY) {
    return { ...base, readOnly: false, version: inspectSqlite(file).version, ms: Date.now() - started };
  }

  const folder = path.dirname(file);
  if (!existsSync(folder)) {
    throw new ConfigurationError(`LakesORM: the folder of the SQLite database, ${folder}, does not exist: create it (the first migration then makes the file)`);
  }
  const writable = (target: string) => { try { accessSync(target, constants.W_OK); return true; } catch { return false; } };
  if (!existsSync(file)) {
    return { ...base, missing: true, readOnly: !writable(folder), version: '', ms: Date.now() - started };
  }

  const { version, journalMode } = inspectSqlite(file);
  return { ...base, readOnly: !writable(file) || !writable(folder), version, journalMode, ms: Date.now() - started };
}

/**
 * `lakes database -k`: checks the settings LakesORM reads and connects once to every database,
 * printing one ✅ SUCCESS / ⚠️ WARN / ❌ FAIL line per item.
 */
@Injectable()
export class LakesPoolCheckCtl {
  /** How long a connection test waits for a database, in seconds. */
  static readonly WAIT_SECONDS = 5;

  /** The connection test: a real connection by default; tests replace it. */
  probe: ProbeDatabase = probeDatabase;

  // the lines of the report being made
  private results: CheckResult[] = [];
  // how long each connection test waits: CONNECTION_WAIT_TIME, at most WAIT_SECONDS
  private waitSeconds = LakesPoolCheckCtl.WAIT_SECONDS;
  // DB_DRIVER=sqlite: a local file, with settings of its own
  private sqlite = false;

  /**
   * Checks every setting and database, prints the report and returns its lines. Any failure is a
   * ConfigurationError at the end (after the whole report), so the CLI exits with code 1.
   */
  async run(): Promise<CheckResult[]> {
    this.results = [];
    lakesLogger().info('Checking the database settings and connections\n');

    // database-config.ts: a file that can't be loaded ends the check, since every other setting may come from it
    let config;
    try {
      config = LakesPool.databaseConfig();
    } catch (error) {
      this.add('fail', databaseConfigPath, this.text(error));
      return this.finish();
    }

    if (config) {
      const writes = LakesPool.databaseEntries('writes').length;
      const replicas = LakesPool.databaseEntries('replicas').length;
      this.add('success', databaseConfigPath, `loaded: ${writes} write database(s), ${replicas} replica(s) listed`);
    } else {
      this.add('success', databaseConfigPath, 'not there: DATABASE_URL of .env is the database (bun run lakes database -c writes one)');
    }

    // the pool settings; each one fails on its own line, and the check goes on
    const driver = this.checkDriver();
    this.sqlite = driver === 'sqlite';
    const size = this.attempt('CONNECTION_LIMIT', () => this.sqlite
      ? `${LakesPool.size()} transaction connections kept open at most`
      : `${LakesPool.size()} connections per pool`, LakesPool.size);
    this.waitSeconds = LakesPoolCheckCtl.WAIT_SECONDS;
    this.attempt('CONNECTION_WAIT_TIME', () => {
      const wait = LakesPool.waitTime(driver || 'pgsql');
      if (wait !== 'infinite') this.waitSeconds = Math.min(wait, LakesPoolCheckCtl.WAIT_SECONDS);
      if (this.sqlite) {
        return wait === 'infinite' ? 'a write waits for a running transaction without a limit' : `a write waits at most ${wait} s for a running transaction`;
      }
      return wait === 'infinite' ? 'a query waits for a connection without a limit' : `a query waits at most ${wait} s for a connection`;
    });
    if (this.sqlite) this.checkSqliteSettings();
    else this.checkPostgresSettings(Boolean(config));

    // then one connection to each database
    if (config) await this.checkConfiguredDatabases(size);
    else await this.checkDatabaseUrl(size);

    return this.finish();
  }

  // SSL and sticky reads, which only PostgreSQL has, and APP_KEY
  private checkPostgresSettings(config: boolean): void {
    this.attempt('SSL_MODE', () => {
      const ssl = LakesPool.sslMode();
      return ssl === undefined ? "not set: the driver's default (no SSL, unless the URL has sslmode=...)"
        : ssl ? 'on: connections use SSL/TLS, the certificate is verified' : 'off: connections do not use SSL';
    });
    const sslPath = LakesPool.sslPath();
    if (sslPath) {
      this.attempt('SSL_PATH', () => {
        PostgresPool.certificate(sslPath);
        return `the server's certificate is verified with ${sslPath}`;
      });
    }
    this.checkAppKey();
    if (config) this.attempt('sticky reads', () => LakesPool.stickyReads()
      ? `on: reads within ${LakesPool.stickySeconds()} s of a write go to the write database`
      : 'off');
  }

  // a SQLite file has no SSL and no replicas to be sticky about: SSL_MODE or SSL_PATH set is a failure
  private checkSqliteSettings(): void {
    let ssl: boolean | undefined;
    try {
      ssl = LakesPool.sslMode();
    } catch (error) {
      this.add('fail', 'SSL_MODE', this.text(error));
    }
    if (ssl || LakesPool.sslPath()) {
      this.add('fail', 'SSL_MODE', 'SSL_MODE and SSL_PATH are for a PostgreSQL server; a SQLite database is a local file: remove them');
    }
    this.checkAppKey();
  }

  // ---- settings ----

  // DB_DRIVER: set, and pgsql or sqlite; returns it ('' when not set)
  private checkDriver(): string {
    const driver = LakesPool.driver();
    if (!driver) this.add('fail', 'DB_DRIVER', this.text(LakesPool.MISSING_DRIVER));
    else if (!LakesPool.DRIVERS.includes(driver)) {
      this.add('fail', 'DB_DRIVER', LakesPool.unsupportedDriver(driver).replace(/^DB_DRIVER /, ''));
    }
    else this.add('success', 'DB_DRIVER', driver === 'sqlite' ? 'sqlite (SQLite, through Bun)' : 'pgsql (PostgreSQL)');
    return driver;
  }

  // APP_KEY: not set is only a warning; a set key must be 32 bytes
  private checkAppKey(): void {
    const appKey = LakesPool.appKey();
    if (!appKey) {
      this.add('warn', 'APP_KEY', 'not set: only needed for encrypted columns and ids (bun run lakes key -g writes one)');
      return;
    }
    this.attempt('APP_KEY', () => {
      LakesCrypto.forKey(appKey);
      return 'set, 32 bytes';
    });
  }

  // ---- databases ----

  // no database-config.ts: DATABASE_URL is the one database to connect to
  private async checkDatabaseUrl(size: number | undefined): Promise<void> {
    // without database-config.ts, LakesPool's shared pool is the one of DATABASE_URL
    const url = process.env.DATABASE_URL;
    if (!url || url.trim() === '') {
      this.add('fail', 'DATABASE_URL', this.text(LakesPool.MISSING_URL));
      return;
    }
    // a URL LakesPool can't parse fails when it opens the pool, with its own message
    await this.connect('DATABASE_URL', url, 'write', size);
  }

  // every write database (the first takes the writes, the next ones are standbys), then every replica;
  // an entry set in part is a failure for a write and a warning for a replica, which is only left out
  private async checkConfiguredDatabases(size: number | undefined): Promise<void> {
    const writes = LakesPool.databaseEntries('writes');
    const replicas = LakesPool.databaseEntries('replicas');
    const seen = new Map<string, string>();
    let firstWrite = true;

    for (const { entry, index } of writes) {
      const name = `write database ${index + 1}`;
      if (LakesPool.isUnset(entry)) {
        this.add('warn', name, 'not set (the variables it reads are empty): left out');
        continue;
      }
      let url: string;
      try {
        url = LakesPool.toUrl(entry, 'writes', index);
      } catch (error) {
        this.add('fail', name, this.text(error));
        continue;
      }
      const role = firstWrite ? 'write' : 'standby';
      firstWrite = false;
      this.duplicate(seen, url, name);
      await this.connect(name, url, role, size);
    }

    if (!writes.some(({ entry }) => !LakesPool.isUnset(entry))) {
      this.add('fail', 'writes', this.text(LakesPool.MISSING_WRITE));
    }

    // a SQLite database is one file: one write database, no replica
    if (this.sqlite) {
      for (const [list, read] of [['writes', LakesPool.writeUrl], ['replicas', LakesPool.replicaUrls]] as const) {
        try {
          read();
        } catch (error) {
          this.add('fail', list, this.text(error));
        }
      }
      return;
    }

    if (replicas.length === 0) {
      this.add('success', 'replicas', 'none: reads go to the write database');
    }
    for (const { entry, index } of replicas) {
      const name = `replica ${index + 1}`;
      if (LakesPool.isUnset(entry)) {
        this.add('warn', name, 'not set (the variables it reads are empty): left out, reads go to the other databases');
        continue;
      }
      let url: string;
      try {
        url = LakesPool.toUrl(entry, 'replicas', index);
      } catch (error) {
        this.add('warn', name, `${this.text(error)}; it is left out until then`);
        continue;
      }
      this.duplicate(seen, url, name);
      await this.connect(name, url, 'replica', size);
    }
  }

  // two entries for the same database: the reads meant to spare the write database would run on it
  private duplicate(seen: Map<string, string>, url: string, name: string): void {
    const target = describeDatabase(url);
    const other = seen.get(target);
    if (other) this.add('warn', name, `is the same database as ${other} (${target})`);
    else seen.set(target, name);
  }

  // connects once with `probe`, then checks the database fits its role: a write must accept writes, a replica
  // should not, and the server should allow CONNECTION_LIMIT connections
  private async connect(name: string, url: string, role: 'write' | 'standby' | 'replica', size: number | undefined): Promise<void> {
    const item = `${name} (${describeDatabase(url)})`;
    let probe: DatabaseProbe;
    try {
      probe = await this.probe(url, this.waitSeconds);
    } catch (error) {
      const failure = toLakesOrmError(error, { connectionString: url });
      const reason = failure instanceof Error ? failure.message : String(failure);
      const cause = failure instanceof Error && failure.cause instanceof Error ? failure.cause.message : '';
      const timedOut = /timeout|timed out/i.test(`${reason} ${cause}`);
      this.add('fail', item, timedOut
        ? `no answer within ${this.waitSeconds} s: check the host and port, and that the server is running and reachable from here`
        // the advice of the error is for a query; this one says what the check found
        : this.text(reason).replace(/\. Check DATABASE_URL \(or [^)]*\) and that the server is running$/, ''));
      return;
    }

    if (probe.driver === 'sqlite') {
      this.sqliteResult(item, probe);
      return;
    }

    const where = `connected as ${probe.user} to ${probe.database}, PostgreSQL ${probe.version}, ${probe.ms} ms`;
    if (role !== 'replica' && probe.readOnly) {
      this.add('fail', item, `${where}, but it is read-only (a standby in recovery): ${role === 'write' ? 'writes will fail; list the primary first in writes' : 'it can\'t take writes after a failover'}`);
    } else if (role === 'replica' && !probe.readOnly) {
      this.add('warn', item, `${where}; it accepts writes: check it is a replica of the write database, or reads may see other data`);
    } else if (size !== undefined && probe.maxConnections < size) {
      this.add('warn', item, `${where}; the server allows ${probe.maxConnections} connections, fewer than CONNECTION_LIMIT (${size})`);
    } else {
      const label = role === 'write' ? 'takes the writes' : role === 'standby' ? 'standby: takes the writes if the one before can\'t be reached' : 'takes reads';
      this.add('success', item, `${where}; ${label}`);
    }
  }

  // a SQLite file: there, or made by the first migration; it and its folder must be writable
  private sqliteResult(item: string, probe: DatabaseProbe): void {
    if (probe.database === SQLITE_MEMORY) {
      this.add('warn', item, `in memory, SQLite ${probe.version}: each process starts with a new, empty database; give a file for the application`);
    } else if (probe.missing) {
      if (probe.readOnly) this.add('fail', item, `not there yet, and its folder can't be written: check the rights on ${path.dirname(probe.database)}`);
      else this.add('success', item, 'not there yet: the first migration (bun run lakes migrate -u) makes it');
    } else if (probe.readOnly) {
      this.add('fail', item, `SQLite ${probe.version}, but the file or its folder can only be read: writes will fail; check their rights`);
    } else {
      this.add('success', item, `SQLite ${probe.version}, ${probe.journalMode} journal, ${probe.ms} ms; takes the reads and the writes`);
    }
  }

  // ---- report ----

  // a success line made by `describe`, or a failure line with the error it throws; returns `value()`, undefined on a failure
  private attempt<T>(item: string, describe: () => string, value?: () => T): T | undefined {
    try {
      this.add('success', item, describe());
      return value?.();
    } catch (error) {
      this.add('fail', item, this.text(error));
      return undefined;
    }
  }

  // records a line and prints it at its level: info, warn or error
  private add(status: CheckStatus, item: string, message: string): void {
    this.results.push({ status, item, message });
    const line = `${CHECK_MARKS[status]}  ${item}: ${message}`;
    if (status === 'success') lakesLogger().info(line);
    else if (status === 'warn') lakesLogger().warn(line);
    else lakesLogger().error(line);
  }

  // an error's message without the LakesORM: prefix, which the report line doesn't need
  private text(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    return message.replace(/^(LakesORM: )+/, '');
  }

  // prints the totals; throws a ConfigurationError when anything failed, else returns the lines
  private finish(): CheckResult[] {
    const count = (status: CheckStatus) => this.results.filter((result) => result.status === status).length;
    const failed = count('fail');
    const warned = count('warn');
    lakesLogger().info(`\n${CHECK_EMOJI.success} ${count('success')} success, ${CHECK_EMOJI.warn}  ${warned} warning(s), ${CHECK_EMOJI.fail} ${failed} problem(s)`);
    if (failed > 0) {
      throw new ConfigurationError(`LakesORM: ${failed} problem(s) found in the database settings: fix the lines marked ❌ FAIL above`);
    }
    return this.results;
  }
}

// the mark of each status in the totals line
const CHECK_EMOJI: Record<CheckStatus, string> = { success: '✅', warn: '⚠️', fail: '❌' };
// padded to the length of SUCCESS, so the items line up
const CHECK_MARKS: Record<CheckStatus, string> = { success: '✅ SUCCESS', warn: '⚠️ WARN ', fail: '❌ FAIL ' };
