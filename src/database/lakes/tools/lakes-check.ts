// lakes-check.ts
//
// `bun run lakes database --check`: goes through the settings the project gives LakesORM (database-config.ts
// or DATABASE_URL, DB_DRIVER, CONNECTION_LIMIT, CONNECTION_WAIT_TIME, APP_KEY) and connects once to every
// database (each write database, standbys included, and each replica), then prints one line per item: success, a
// warning, or a failure with what to fix. Nothing is written and no pool is opened; a password is never printed.

import { Client } from 'pg';
import { Injectable } from '../../../../container';
import { LakesPool } from './lakes-pool';
import { LakesCrypto } from './lakes-crypto';
import { ConfigurationError, describeDatabase, toLakesOrmError } from './lakes-error';
import { lakesLogger } from './lakes-logger';
import { databaseConfigPath } from './files-location';
import type { CheckResult, CheckStatus, DatabaseProbe, ProbeDatabase } from '../interfaces/check';

/** Opens one pg connection to `url`, reads what the check needs and closes it. */
export const probeDatabase: ProbeDatabase = async (url, waitSeconds) => {
  const started = Date.now();
  const client = new Client({ connectionString: url, connectionTimeoutMillis: Math.round(waitSeconds * 1000) });
  try {
    await client.connect();
    const { rows } = await client.query(
      `SELECT current_database() AS database, current_user AS "user", pg_is_in_recovery() AS "readOnly",
              current_setting('server_version') AS version, current_setting('max_connections')::int AS "maxConnections"`
    );
    const row = rows[0];
    // server_version can carry the build: "17.2 (Debian 17.2-1.pgdg120+1)"
    return { ...row, version: String(row.version).split(" ")[0], ms: Date.now() - started } as DatabaseProbe;
  } finally {
    await client.end().catch(() => undefined);
  }
};

@Injectable()
export class LakesCheck {
  /** How long a connection test waits for a database, in seconds. */
  static readonly WAIT_SECONDS = 5;

  /** The connection test: a real connection by default; tests replace it. */
  probe: ProbeDatabase = probeDatabase;

  private results: CheckResult[] = [];

  /**
   * Checks every setting and database, prints the report and returns its lines. Any failure is a
   * ConfigurationError at the end (after the whole report), so the CLI exits with code 1.
   */
  async run(): Promise<CheckResult[]> {
    this.results = [];
    lakesLogger().info('Checking the database settings and connections\n');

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

    const driver = this.checkDriver();
    const size = this.attempt('CONNECTION_LIMIT', () => `${LakesPool.size()} connections per pool`, LakesPool.size);
    this.attempt('CONNECTION_WAIT_TIME', () => {
      const wait = LakesPool.waitTime(driver || 'pgsql');
      return wait === 'infinite' ? 'a query waits for a connection without a limit' : `a query waits at most ${wait} s for a connection`;
    });
    this.checkAppKey();
    if (config) this.attempt('sticky reads', () => LakesPool.stickyReads()
      ? `on: reads within ${LakesPool.stickySeconds()} s of a write go to the write database`
      : 'off');

    if (config) await this.checkConfiguredDatabases(size);
    else await this.checkDatabaseUrl(size);

    return this.finish();
  }

  // ---- settings ----

  private checkDriver(): string {
    const driver = LakesPool.driver();
    if (!driver) this.add('fail', 'DB_DRIVER', this.text(LakesPool.MISSING_DRIVER));
    else if (driver !== 'pgsql') this.add('fail', 'DB_DRIVER', `'${driver}' is not supported; LakesORM runs on PostgreSQL: set DB_DRIVER=pgsql`);
    else this.add('success', 'DB_DRIVER', 'pgsql');
    return driver;
  }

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

  private async checkDatabaseUrl(size: number | undefined): Promise<void> {
    const url = process.env.DATABASE_URL;
    if (!url || url.trim() === '') {
      this.add('fail', 'DATABASE_URL', 'not set: add it to .env (postgres://user:password@host:5432/my_database), or write database-config.ts with bun run lakes database -c');
      return;
    }
    if (/^postgres(ql)?:\/\//i.test(url)) {
      try {
        new URL(url);
      } catch {
        this.add('fail', 'DATABASE_URL', 'not a valid URL: percent-encode the special characters of the user name and password (# as %23, / as %2F, @ as %40, : as %3A)');
        return;
      }
    }
    await this.connect('DATABASE_URL', url, 'write', size);
  }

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

  private async connect(name: string, url: string, role: 'write' | 'standby' | 'replica', size: number | undefined): Promise<void> {
    const item = `${name} (${describeDatabase(url)})`;
    let probe: DatabaseProbe;
    try {
      probe = await this.probe(url, LakesCheck.WAIT_SECONDS);
    } catch (error) {
      const failure = toLakesOrmError(error, { connectionString: url });
      const reason = failure instanceof Error ? failure.message : String(failure);
      const timedOut = /timeout|timed out/i.test(reason);
      this.add('fail', item, timedOut
        ? `no answer within ${LakesCheck.WAIT_SECONDS} s: check the host and port, and that the server is running and reachable from here`
        // the advice of the error is for a query; this one says what the check found
        : this.text(reason).replace(/\. Check DATABASE_URL \(or [^)]*\) and that the server is running$/, ''));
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

  // ---- report ----

  private attempt<T>(item: string, describe: () => string, value?: () => T): T | undefined {
    try {
      this.add('success', item, describe());
      return value?.();
    } catch (error) {
      this.add('fail', item, this.text(error));
      return undefined;
    }
  }

  private add(status: CheckStatus, item: string, message: string): void {
    this.results.push({ status, item, message });
    const line = `${CHECK_MARKS[status]}  ${item}: ${message}`;
    if (status === 'success') lakesLogger().info(line);
    else if (status === 'warn') lakesLogger().warn(line);
    else lakesLogger().error(line);
  }

  private text(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    return message.replace(/^(LakesORM: )+/, '');
  }

  private finish(): CheckResult[] {
    const count = (status: CheckStatus) => this.results.filter((result) => result.status === status).length;
    const failed = count('fail');
    const warned = count('warn');
    lakesLogger().info(`\n${count('success')} success, ${warned} warning(s), ${failed} problem(s)`);
    if (failed > 0) {
      throw new ConfigurationError(`LakesORM: ${failed} problem(s) found in the database settings: fix the lines marked FAIL above`);
    }
    return this.results;
  }
}

const CHECK_MARKS: Record<CheckStatus, string> = { success: 'success', warn: 'WARN   ', fail: 'FAIL   ' };
