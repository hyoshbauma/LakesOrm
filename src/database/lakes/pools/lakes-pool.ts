// lakes-pool.ts
import { Pool } from 'pg';
import { ConfigurationError, ConnectionError, LakesError, toLakesOrmError } from '../tools/lakes-error';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { TransactionContext } from '../interfaces/transaction';
import type { BuiltQuery } from '../interfaces/structure';
import type { LakesOrm, LakesResult, LakesTransactionClient } from '../interfaces/driver';
import type { Dialect } from '../interfaces/dialect';
import { dialectFor } from '../tools/dialects';
import type { TableSettings } from '../interfaces/encryption';
import { LakesHydrator } from '../hydrator/lakes-hydrator';
import type { DriverPool, LakesPoolSettings, LakesPoolStats, LakesPoolWaitTime } from '../interfaces/pool';
import { SQLITE_MEMORY, SqlitePool } from './sqlite-pool';
import { existsSync, readFileSync } from 'node:fs';
import { X509Certificate } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { databaseConfigPath } from '../tools/files-location';
import { warnOnce, lakesLogger } from '../tools/lakes-logger';
import type { DatabaseConfig, DatabaseConnectionConfig } from '../interfaces/database-config';

// the two lists of databases in database-config.ts
type DatabaseList = 'writes' | 'replicas';

/**
 * The open transaction of the code running now (a DB.transaction() callback, or the code after
 * DB.beginTransaction()): every query made there, however deep, runs on its client instead of the pool.
 */
export const transactions = new AsyncLocalStorage<TransactionContext>();

/**
 * Set while a TransactionBuilder operation runs: only its c.query() reaches the transaction,
 * so every other query made there (models, execute(), DB.rawQuery(), DB.transaction()) is refused.
 */
export const transactionOperations = new AsyncLocalStorage<true>();

/**
 * How LakesORM reaches the database: the connection pools and every query sent on them.
 *
 * Made with no arguments (`new LakesPool()`), it is a database connection: the one each builder,
 * model and service holds. It reads DATABASE_URL from .env when it is made (the driver on every use), and sends
 * every query (sendQuery(), rows(), firstRow()) on the shared pool of DATABASE_URL, or on the client
 * of the open transaction. Made with a pg pool (LakesPool.open()), it is that pool.
 *
 * A pool decides everything about connections:
 * - Pool size: up to CONNECTION_LIMIT connections are open at once (15 by default); a query made
 *   while they are all busy waits for one to be free.
 * - Wait time: how long a query waits for a connection before it fails, in seconds:
 *   CONNECTION_WAIT_TIME for pgsql ('infinite' by default), 10 seconds for mysql.
 * - Reuse: a query borrows an open connection and gives it back as soon as it is done.
 * - Staying open: idle connections are kept open, with TCP keep-alive, ready for the next query,
 *   and they don't keep a script running once its work is done.
 * - Giving back: a transaction's client goes back open, unless it may still be inside its
 *   transaction (its ROLLBACK or COMMIT failed): then it is closed.
 *
 * The class keeps the open pools, one per connection string, shared by every connection:
 * LakesPool.pool(), get(), set(), delete() and closeAll() (what DB.disconnect() runs).
 *
 * The project's configuration: LakesPool loads src/database/lakes/database-config.ts (`bun run lakes
 * database --config`), when the project has one, the first time it needs a setting (databaseConfig()).
 * Its driver, appKey, connectionLimit, connectionWaitTime, sslMode and sslPath come before DB_DRIVER, APP_KEY,
 * CONNECTION_LIMIT, CONNECTION_WAIT_TIME, SSL_MODE and SSL_PATH of .env; its `writes` replace DATABASE_URL (the first
 * one, or the next one once it can't be reached), and reads (readRows(), readFirstRow(): the SELECTs of
 * the query builders) go to its `replicas` in turn, and to the write database only when every replica is
 * busy (60% of its connections in use, REPLICA_BUSY); reads never take more than half of the write database's connections (readSlots()), so the
 * rest are always kept for writes. Each database gets a pool of its own, with the same settings.
 * Every query inside a transaction runs on the transaction's client.
 */
export class LakesPool {
  /** The open pools, one per connection string. */
  private static readonly pools = new Map<string | undefined, LakesPool>();

  /** When the last write was sent (Date.now()); 0: none yet. Reads go to the write database for stickySeconds after it. */
  private static lastWrite = 0;

  /** How many connections a pool keeps open when CONNECTION_LIMIT is not set. */
  static readonly DEFAULT_SIZE = 15;

  /** How long a query waits for a connection by default, per driver (DB_DRIVER), in seconds. */
  static readonly DEFAULT_WAIT_TIME: Readonly<Record<string, LakesPoolWaitTime>> = { pgsql: 'infinite', sqlite: 5, mysql: 10 };

  /** The drivers whose wait time can be set with CONNECTION_WAIT_TIME. */
  static readonly WAIT_TIME_DRIVERS: readonly string[] = ['pgsql', 'sqlite'];

  /** The drivers LakesORM runs on (DB_DRIVER): PostgreSQL, and SQLite through Bun's bun:sqlite. */
  static readonly DRIVERS: readonly string[] = ['pgsql', 'sqlite'];

  /** The driver of its settings, or else the driver of the project (LakesPool.driver(), read on every use): pgsql or sqlite. */
  get driver(): string {
    return this.settings?.driver ?? LakesPool.driver();
  }
  /**
   * The SQL dialect of its driver (the driver of lakesOrm, so a fake one in tests counts): what the
   * builders ask for the SQL that differs between databases.
   */
  get dialect(): Dialect {
    return dialectFor(this.lakesOrm.driver);
  }
  /** DATABASE_URL when it was made, or the connection string of its settings. */
  readonly connectionString?: string;
  /** The driver and where queries run; tests replace it with a fake. */
  lakesOrm: LakesOrm;

  /**
   * @param pool The pg pool, made by LakesPool.open(); a fake one in tests. Without it, a connection
   *   to the shared pool of DATABASE_URL.
   * @param settings How it was made (undefined for a pool made elsewhere).
   * @param hydrator The names, rows and encryption of the table the connection works on.
   */
  constructor(
    private readonly pool?: DriverPool,
    readonly settings?: LakesPoolSettings,
    readonly hydrator: LakesHydrator = new LakesHydrator(),
  ) {
    this.connectionString = settings?.connectionString ?? process.env.DATABASE_URL;
    this.lakesOrm = this.connectionFor();
  }

  /** The error of a missing DATABASE_URL (without it, pg would quietly try localhost:5432). */
  static readonly MISSING_URL = "LakesORM: DATABASE_URL is not set. Add it to the project's .env, for example "
    + "DATABASE_URL=postgres://user:password@localhost:5432/my_database, or list the database in the writes of "
    + "src/database/lakes/database-config.ts (bun run lakes database --config)";

  /** The error of a missing DB_DRIVER. */
  static readonly MISSING_DRIVER = "LakesORM: DB_DRIVER is not set. Add it to the project's .env: DB_DRIVER=pgsql "
    + "(PostgreSQL) or DB_DRIVER=sqlite (or set driver in src/database/lakes/database-config.ts)";

  /**
   * A database connection for one table: its queries go to the shared pool of DATABASE_URL (or the open
   * transaction), and its hydrator reads `table` (the encrypted columns and ids, the name) on every use.
   *
   *   protected readonly connection = LakesPool.connection(() => ({ values: this.encryptedColumns, ids: this.encryptedIds, table: this.tableName }));
   */
  static connection(table?: () => TableSettings): LakesPool {
    return new LakesPool(undefined, undefined, new LakesHydrator(table));
  }

  /** The pool of `connectionString`: opened on first use (with the settings of `driver`), and again after it was ended. */
  static pool(connectionString?: string, driver: string = 'pgsql'): LakesPool {
    let pool = LakesPool.pools.get(connectionString);

    if (!pool || pool.ending) {
      // without DATABASE_URL, pg would quietly try localhost:5432
      if (!connectionString) throw new ConfigurationError(LakesPool.MISSING_URL);
      pool = LakesPool.open(connectionString, driver);
      LakesPool.pools.set(connectionString, pool);
    }

    return pool;
  }

  /** The pool kept for `connectionString`, if any (none is opened). */
  static get(connectionString?: string): LakesPool | undefined {
    return LakesPool.pools.get(connectionString);
  }

  /** Use `pool` for `connectionString`: a pg pool made by the application, or a fake one in tests. */
  static set(connectionString: string | undefined, pool: LakesPool | DriverPool): void {
    LakesPool.pools.set(connectionString, pool instanceof LakesPool ? pool : new LakesPool(pool));
  }

  /** Forget the pool of `connectionString`, without ending it. */
  static delete(connectionString?: string): void {
    LakesPool.pools.delete(connectionString);
  }

  /** End every pool, so the process can exit; the next query opens a new pool. */
  static async closeAll(): Promise<void> {
    const pools = [...LakesPool.pools.values()];
    LakesPool.pools.clear();
    await Promise.all(pools.filter((pool) => !pool.ending).map((pool) => pool.end()));
  }

  /** The driver: `driver` of database-config.ts, or DB_DRIVER of .env ('' when neither is set). */
  static driver(): string {
    return LakesPool.setting('driver', 'DB_DRIVER') ?? '';
  }

  // ---- the project's database configuration: src/database/lakes/database-config.ts ----

  // undefined: not loaded yet; null: the project has none
  private static databaseConfigValue: DatabaseConfig | null | undefined;
  // the replica the next read goes to
  private static nextRead = 0;
  // the write database in use: the first one, until it can't be reached
  private static writeIndex = 0;

  /**
   * The project's database configuration: src/database/lakes/database-config.ts (`bun run lakes database
   * --config`), loaded from the working directory the first time a setting is needed (the driver,
   * APP_KEY, the pool size, a database...); null when the project has none. A file that can't be loaded
   * is a ConfigurationError, and is loaded again the next time, once it is fixed.
   */
  static databaseConfig(): DatabaseConfig | null {
    if (LakesPool.databaseConfigValue === undefined) LakesPool.loadDatabaseConfig();
    return LakesPool.databaseConfigValue ?? null;
  }

  /** Use `config` (null: none) instead of the file: what defineDatabaseConfig() and tests call. */
  static useDatabaseConfig(config: DatabaseConfig | null): void {
    LakesPool.databaseConfigValue = config;
    LakesPool.nextRead = 0;
    LakesPool.writeIndex = 0;
  }

  /** Forget the configuration: the next setting needed loads the file again. */
  static resetDatabaseConfig(): void {
    LakesPool.useDatabaseConfig(null);
    LakesPool.databaseConfigValue = undefined;
  }

  /**
   * Loads the configuration from `file` (relative to the working directory) and uses it: its default
   * export. Null, and no configuration, when there is no such file. Loaded synchronously, so that the
   * first setting needed has it, even before any query (APP_KEY to encrypt a value, for example).
   */
  static loadDatabaseConfig(file: string = databaseConfigPath): DatabaseConfig | null {
    const filePath = path.resolve(process.cwd(), file);
    if (!existsSync(filePath)) {
      LakesPool.useDatabaseConfig(null);
      return null;
    }

    let module: { default?: unknown };
    try {
      module = createRequire(import.meta.url)(filePath);
    } catch (error) {
      throw new ConfigurationError(`LakesORM: ${file} could not be loaded: ${(error as Error).message}`, { cause: error });
    }

    // a file that only calls defineDatabaseConfig() has set it already
    const config = module.default ?? LakesPool.databaseConfigValue;
    if (typeof config !== 'object' || config === null) {
      throw new ConfigurationError(
        `LakesORM: ${file} must export its configuration as default: export default defineDatabaseConfig({ writes: [...], replicas: [...] })`
      );
    }

    for (const list of ['writes', 'replicas'] as const) {
      const entries = (config as DatabaseConfig)[list];
      if (entries !== undefined && !Array.isArray(entries)) {
        throw new ConfigurationError(`LakesORM: ${list} in ${file} must be a list of databases`);
      }
    }

    LakesPool.useDatabaseConfig(config as DatabaseConfig);
    return config as DatabaseConfig;
  }

  /**
   * A setting of database-config.ts (driver, appKey, connectionLimit, connectionWaitTime, sslMode, sslPath), or else the
   * variable `env` of .env; undefined when neither is set.
   */
  static setting(field: 'driver' | 'appKey' | 'connectionLimit' | 'connectionWaitTime' | 'sslMode' | 'sslPath', env: string): string | undefined {
    const value = LakesPool.databaseConfig()?.[field];
    if (value !== undefined && value !== null && String(value).trim() !== '') return String(value);
    return process.env[env];
  }

  /** APP_KEY, the key of encrypted columns and ids: `appKey` of database-config.ts, or APP_KEY of .env. */
  static appKey(): string | undefined {
    return LakesPool.setting('appKey', 'APP_KEY');
  }

  /** How long after a write the reads go to the write database, by default (stickySeconds of database-config.ts). */
  static readonly STICKY_SECONDS = 10;

  /** Whether a read that follows a write goes to the write database: `sticky` of the configuration, on when left out. */
  static stickyReads(): boolean {
    return LakesPool.databaseConfig()?.sticky !== false;
  }

  /** `stickySeconds` of the configuration, STICKY_SECONDS when left out; anything but a number of 0 or more is a ConfigurationError. */
  static stickySeconds(): number {
    const seconds = LakesPool.databaseConfig()?.stickySeconds;
    if (seconds === undefined) return LakesPool.STICKY_SECONDS;
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
      throw new ConfigurationError(`LakesORM: stickySeconds in ${databaseConfigPath} must be a number of seconds, 0 or more (it is '${seconds}')`);
    }
    return seconds;
  }

  /** The error of a database-config.ts whose `writes` gives no database. */
  static readonly MISSING_WRITE = `LakesORM: ${databaseConfigPath} has no write database: its writes are empty, or the `
    + `variables they read are not set. Set them in .env (DB_HOST, DB_USERNAME, DB_PASSWORD, DB_DATABASE, or DATABASE_URL with `
    + `--url), or list the database in writes: { host, port, username, password, database } or { url }`;

  /**
   * The connection string of the write database in use: the first of `writes` that is set, or the next
   * one after writeFailed(); undefined when the project has no database-config.ts (DATABASE_URL is used).
   * With a database-config.ts, the write database is required: empty `writes` (or writes whose
   * variables are all missing) are a ConfigurationError that says what to set.
   */
  static writeUrl(): string | undefined {
    if (LakesPool.databaseConfig() === null) return undefined;

    const writes = LakesPool.configured('writes');
    if (writes.length === 0) throw new ConfigurationError(LakesPool.MISSING_WRITE);
    if (writes.length > 1 && LakesPool.driver() === 'sqlite') {
      throw new ConfigurationError(`LakesORM: ${databaseConfigPath} lists ${writes.length} write databases; a SQLite database is one file: keep one in writes (DB_DRIVER=sqlite)`);
    }

    const { entry, index } = writes[LakesPool.writeIndex % writes.length]!;
    return LakesPool.toUrl(entry, 'writes', index);
  }

  /**
   * `url` could not be reached: when it is the write database in use and `writes` has another one,
   * the next queries go to the next one (back to the first after the last).
   */
  static writeFailed(url: string | undefined): void {
    const writes = LakesPool.configured('writes');
    if (writes.length < 2 || url === undefined) return;

    let current: string;
    try {
      current = LakesPool.writeUrl()!;
    } catch {
      return;
    }
    if (current !== url) return;

    const from = LakesPool.writeIndex % writes.length;
    LakesPool.writeIndex = (from + 1) % writes.length;
    lakesLogger().warn(
      `LakesORM: write database ${writes[from]!.index + 1} of ${databaseConfigPath} could not be reached; `
      + `the next queries go to write database ${writes[LakesPool.writeIndex]!.index + 1}`
    );
  }

  /**
   * The connection strings of the replicas reads can use, in the order of database-config.ts. A replica
   * that is not set is left out; one set only in part, or with a wrong port or URL, is left out with a warning.
   */
  static replicaUrls(): string[] {
    const configured = LakesPool.configured('replicas');
    if (configured.length > 0 && LakesPool.driver() === 'sqlite') {
      throw new ConfigurationError(
        `LakesORM: ${databaseConfigPath} lists read replicas; a SQLite database is one local file, which has none: `
        + `remove them (bun run lakes database --config --remove-replicas)`
      );
    }

    const replicas: string[] = [];
    for (const { entry, index } of configured) {
      try {
        replicas.push(LakesPool.toUrl(entry, 'replicas', index));
      } catch (error) {
        if (!(error instanceof ConfigurationError)) throw error;
        warnOnce(`${error.message.replace(/\. .*$/, '')}: reads leave it out`);
      }
    }
    return replicas;
  }

  /** Every database listed in `writes` or `replicas` of the configuration, set or not, with its place in the list (what `lakes database --check` goes through). */
  static databaseEntries(list: DatabaseList): { entry: DatabaseConnectionConfig | string | undefined; index: number }[] {
    const entries: (DatabaseConnectionConfig | string | undefined)[] = LakesPool.databaseConfig()?.[list] ?? [];
    return entries.map((entry, index) => ({ entry, index }));
  }

  // the databases of `list` that are set (an entry whose variables are all missing is left out), with their place in the list
  private static configured(list: DatabaseList): { entry: DatabaseConnectionConfig | string | undefined; index: number }[] {
    const entries: (DatabaseConnectionConfig | string | undefined)[] = LakesPool.databaseConfig()?.[list] ?? [];
    return entries
      .map((entry, index) => ({ entry, index }))
      .filter(({ entry }) => !LakesPool.isUnset(entry));
  }

  /** Whether `entry` gives no database at all: no url, or none of host, username and database (port and password alone don't count). */
  static isUnset(entry: DatabaseConnectionConfig | string | undefined | null): boolean {
    const blank = (value: unknown) => value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
    if (blank(entry)) return true;
    if (typeof entry !== 'object' || entry === null) return false;
    if ('url' in entry) return blank(entry.url);
    if ('file' in entry) return blank(entry.file);
    return blank(entry.host) && blank(entry.username) && blank(entry.database);
  }

  /**
   * The connection string of one database of the configuration: its URL, or one made from its host,
   * port, username, password and database (special characters percent-encoded).
   */
  static toUrl(entry: DatabaseConnectionConfig | string | undefined, list: DatabaseList, index: number): string {
    const name = `${list === 'writes' ? 'write database' : 'replica'} ${index + 1} in ${databaseConfigPath}`;

    if (typeof entry === 'string' || (typeof entry === 'object' && entry !== null && 'url' in entry)) {
      const url = typeof entry === 'string' ? entry : entry.url;
      if (typeof url !== 'string' || url.trim() === '') {
        throw new ConfigurationError(
          `LakesORM: ${name} has no url. Set the variable it reads in .env, `
          + `for example postgres://user:password@host:5432/my_database, or remove it from ${list}`
        );
      }
      LakesPool.checkEntryUrl(url, name);
      return url;
    }

    if (typeof entry !== 'object' || entry === null) {
      throw new ConfigurationError(
        `LakesORM: ${name} must be { host, port, username, password, database }, { url } or { file } (SQLite)`
      );
    }

    // a SQLite file: sqlite:<file>
    if ('file' in entry) {
      if (typeof entry.file !== 'string' || entry.file.trim() === '') {
        throw new ConfigurationError(`LakesORM: ${name} has no file. Set the variable it reads in .env, for example ./data/app.db, or remove it from ${list}`);
      }
      return `sqlite:${entry.file.trim()}`;
    }

    const missing = (['host', 'username', 'database'] as const).filter((field) => {
      const value = entry[field];
      return typeof value !== 'string' || value.trim() === '';
    });
    if (missing.length > 0) {
      throw new ConfigurationError(
        `LakesORM: ${name} has no ${missing.join(', ')}. Set the variables it reads in .env `
        + `(DB_HOST, DB_USERNAME, DB_DATABASE ... in the generated file), or remove it from ${list}`
      );
    }

    const port = entry.port === undefined || String(entry.port).trim() === '' ? 5432 : Number(entry.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new ConfigurationError(`LakesORM: the port of ${name} must be a whole number from 1 to 65535 (it is '${entry.port}')`);
    }

    const host = entry.host!.trim();
    // an IPv6 address goes between brackets in a URL
    const hostPart = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
    const password = entry.password ? `:${encodeURIComponent(entry.password)}` : '';

    const url = `postgres://${encodeURIComponent(entry.username!)}${password}@${hostPart}:${port}/${encodeURIComponent(entry.database!)}`;
    LakesPool.checkEntryUrl(url, name);
    return url;
  }

  // a postgres:// URL of an entry that can't be parsed: a ConfigurationError that names the entry, never the URL (it holds the password)
  private static checkEntryUrl(url: string, name: string): void {
    if (!/^postgres(ql)?:\/\//i.test(url)) return;
    try {
      new URL(url);
    } catch {
      // the URL holds the password: it stays out of the message
      throw new ConfigurationError(
        `LakesORM: ${name} is not a valid URL: percent-encode the special characters `
        + `of the user name and password (# as %23, / as %2F, @ as %40, : as %3A), or give it as host, port, username, password, database`
      );
    }
  }


  /**
   * The settings of the pool of DATABASE_URL, for the driver of DB_DRIVER: those of the open pool,
   * or the ones it gets when the first query opens it. No pool is opened, so it works with every
   * driver.
   *
   *   LakesPool.settings();   // { connectionString, driver: 'pgsql', size: 15, waitTime: 'infinite', ... }
   */
  static settings(): LakesPoolSettings {
    const { connectionString, driver } = LakesPool.environment();
    const pool = LakesPool.get(connectionString);

    if (pool && !pool.ending && pool.settings) return pool.settings;
    return LakesPool.settingsFor(connectionString, driver);
  }

  /**
   * What the pool of DATABASE_URL is doing now. No pool is opened, so it works with every driver:
   * before the first query (or with a driver that has no pool open) every count is 0.
   *
   *   LakesPool.stats();   // { size: 15, waitTime: 'infinite', open: 3, idle: 2, waiting: 0 }
   */
  static stats(): LakesPoolStats {
    const { connectionString, driver } = LakesPool.environment();
    const pool = LakesPool.get(connectionString);

    if (pool && !pool.ending) return pool.stats();

    const { size, waitTime } = LakesPool.settingsFor(connectionString, driver);
    return { size, waitTime, open: 0, idle: 0, waiting: 0 };
  }

  // the write database (database-config.ts, once loaded, else DATABASE_URL) and DB_DRIVER; a ConfigurationError when one is missing
  private static environment(): { connectionString: string; driver: string } {
    const connectionString = LakesPool.writeUrl() ?? process.env.DATABASE_URL;
    if (!connectionString) throw new ConfigurationError(LakesPool.MISSING_URL);

    const driver = LakesPool.driver();
    if (!driver) throw new ConfigurationError(LakesPool.MISSING_DRIVER);

    return { connectionString, driver };
  }

  /**
   * A new pool for `connectionString`, with the settings of .env; `overrides` changes some of them
   * (`lakes database --check` gives its own wait time). The pool is not kept: pool() keeps the shared ones.
   */
  static open(connectionString: string, driver: string = 'pgsql', overrides: Partial<Pick<LakesPoolSettings, 'size' | 'waitTime'>> = {}): LakesPool {
    const file = LakesPool.sqliteFile(connectionString, driver);
    LakesPool.checkUrl(connectionString);
    const settings = { ...LakesPool.settingsFor(connectionString, driver), ...overrides };

    if (file !== undefined) {
      // a SQLite database is a local file: SSL is for the connections to a PostgreSQL server
      if (settings.ssl || settings.sslPath) {
        throw new ConfigurationError('LakesORM: SSL_MODE and SSL_PATH are for a PostgreSQL server; a SQLite database is a local file: remove them (DB_DRIVER=sqlite)');
      }
      return new LakesPool(new SqlitePool(file, settings.size, settings.waitTime), settings);
    }

    return new LakesPool(new Pool({
      connectionString: settings.connectionString,
      max: settings.size,
      // pg counts in milliseconds, and 0 is its 'no limit'
      connectionTimeoutMillis: settings.waitTime === 'infinite' ? 0 : Math.round(settings.waitTime * 1000),
      // 0: an idle connection is never closed for being idle (pg closes it after 10 s by default)
      idleTimeoutMillis: settings.stayOpen ? 0 : 10_000,
      keepAlive: settings.keepAlive,
      allowExitOnIdle: settings.exitWhenIdle,
      // not set: pg's own default (no SSL, unless the URL has sslmode=...); sslmode in the URL comes first.
      // With SSL_PATH, the server's certificate is verified against that CA certificate.
      ...(settings.sslPath ? { ssl: { ca: LakesPool.sslCertificate(settings.sslPath) } }
        : settings.ssl !== undefined && { ssl: settings.ssl }),
    }), settings);
  }

  // a postgres:// URL that can't be parsed would be a TypeError at the first query; the message leaves the URL
  // out, since it holds the password
  private static checkUrl(connectionString: string): void {
    if (!/^postgres(ql)?:\/\//i.test(connectionString)) return;
    try {
      new URL(connectionString);
    } catch {
      throw new ConfigurationError(
        "LakesORM: DATABASE_URL is not a valid URL: percent-encode the special characters of the user name and password "
        + "(# as %23, / as %2F, @ as %40, : as %3A)"
      );
    }
  }

  /**
   * The file of a SQLite database (DB_DRIVER=sqlite): the connection string is `sqlite:<file>`, the file
   * relative to the project's folder (sqlite:./data/app.db) or absolute (sqlite:/var/data/app.db), or
   * sqlite::memory: for a database in memory. Undefined for another driver. A connection string that does
   * not go with the driver (a sqlite: one with pgsql, or the other way round) is a ConfigurationError.
   */
  static sqliteFile(connectionString: string, driver: string): string | undefined {
    const match = /^sqlite:(?:\/\/)?(.*)$/i.exec(connectionString.trim());

    if (driver !== 'sqlite') {
      if (match) throw new ConfigurationError(`LakesORM: the database is a SQLite file (sqlite:...) but DB_DRIVER is '${driver}': set DB_DRIVER=sqlite`);
      return undefined;
    }

    if (!match || match[1]!.trim() === '') {
      throw new ConfigurationError(
        "LakesORM: DB_DRIVER is sqlite, so the database must be a file: set DATABASE_URL=sqlite:./data/app.db "
        + "(relative to the project's folder), or { file } in the writes of src/database/lakes/database-config.ts"
      );
    }

    const file = match[1]!.trim();
    return file === SQLITE_MEMORY ? file : path.resolve(process.cwd(), file);
  }

  /** The settings a pool for `connectionString` gets from .env. */
  static settingsFor(connectionString: string, driver: string = 'pgsql'): LakesPoolSettings {
    return {
      connectionString,
      driver,
      size: LakesPool.size(),
      waitTime: LakesPool.waitTime(driver),
      ssl: LakesPool.sslMode(),
      sslPath: LakesPool.sslPath(),
      stayOpen: true,
      keepAlive: true,
      exitWhenIdle: true,
    };
  }

  /** The longest CONNECTION_WAIT_TIME, in seconds: the longest timer JavaScript runs (2^31 - 1 ms, about 24.8 days). */
  static readonly MAX_WAIT_TIME = 2_147_483.647;

  /**
   * How long a query waits for a connection with `driver`, in seconds. For pgsql, CONNECTION_WAIT_TIME
   * from .env: 'infinite', or a number of seconds above 0 (30, 2.5); 'infinite' when it is not set.
   * For mysql, always 10. Anything else in CONNECTION_WAIT_TIME is a ConfigurationError.
   */
  static waitTime(driver: string = 'pgsql'): LakesPoolWaitTime {
    const fallback = LakesPool.DEFAULT_WAIT_TIME[driver] ?? LakesPool.DEFAULT_WAIT_TIME.pgsql!;
    if (!LakesPool.WAIT_TIME_DRIVERS.includes(driver)) return fallback;

    const setting = LakesPool.setting('connectionWaitTime', 'CONNECTION_WAIT_TIME') ?? process.env.connection_wait_time;
    if (setting === undefined || setting.trim() === '') return fallback;
    if (setting.trim().toLowerCase() === 'infinite') return 'infinite';

    const waitTime = Number(setting);
    // under 1 ms, pg would read 0: no limit at all
    if (!Number.isFinite(waitTime) || waitTime < 0.001) {
      throw new ConfigurationError(
        `LakesORM: CONNECTION_WAIT_TIME must be 'infinite' or a number of seconds above 0 (it is '${setting}'); `
        + `remove it from .env to wait without a limit`
      );
    }
    // a timer longer than 2^31 - 1 ms fires at once: every connection would time out
    if (waitTime > LakesPool.MAX_WAIT_TIME) {
      throw new ConfigurationError(
        `LakesORM: CONNECTION_WAIT_TIME can be at most ${LakesPool.MAX_WAIT_TIME} seconds (it is '${setting}'); `
        + `use 'infinite' to wait without a limit`
      );
    }

    return waitTime;
  }

  /**
   * SSL_MODE from .env (or `sslMode` of database-config.ts): true, the connections use SSL/TLS and the
   * server's certificate is verified; false, they don't; undefined when it is not set (pg's default: no
   * SSL, unless the URL has sslmode=...). Not set with SSL_PATH set: true. Anything but true or false is a
   * ConfigurationError, and so is SSL_MODE=false with SSL_PATH set.
   */
  static sslMode(): boolean | undefined {
    const setting = LakesPool.setting('sslMode', 'SSL_MODE');
    const withPath = LakesPool.sslPath() !== undefined;
    if (setting === undefined || setting.trim() === '') return withPath ? true : undefined;

    const value = setting.trim().toLowerCase();
    if (value === 'true') return true;
    if (value === 'false') {
      if (withPath) {
        throw new ConfigurationError("LakesORM: SSL_PATH is set but SSL_MODE is false: set SSL_MODE=true to use the certificate, or remove SSL_PATH");
      }
      return false;
    }

    throw new ConfigurationError(
      `LakesORM: SSL_MODE must be true or false (it is '${setting}'); remove it from .env to use the driver's default (no SSL)`
    );
  }

  /**
   * SSL_PATH from .env (or `sslPath` of database-config.ts): the CA certificate (.pem or .crt) the server's
   * certificate is verified against, as an absolute path (a relative one is from the project's folder,
   * process.cwd()); undefined when it is not set.
   */
  static sslPath(): string | undefined {
    const setting = LakesPool.setting('sslPath', 'SSL_PATH');
    if (setting === undefined || setting.trim() === '') return undefined;
    return path.resolve(process.cwd(), setting.trim());
  }

  /** The extensions SSL_PATH accepts. */
  static readonly SSL_EXTENSIONS = ['.pem', '.crt'];

  /**
   * The CA certificate at `file` (SSL_PATH), in PEM, what pg takes. The file is a .pem or a .crt, holding
   * the certificate(s) in PEM or one in DER (binary, common for .crt), which is turned into PEM. Another
   * extension, a file that can't be read, or one that holds no certificate is a ConfigurationError that names it.
   */
  static sslCertificate(file: string): string {
    const extension = path.extname(file).toLowerCase();
    if (!LakesPool.SSL_EXTENSIONS.includes(extension)) {
      throw new ConfigurationError(`LakesORM: SSL_PATH: ${file} must be a .pem or .crt certificate file`);
    }

    let content: Buffer;
    try {
      content = readFileSync(file);
    } catch {
      throw new ConfigurationError(`LakesORM: SSL_PATH: no certificate file can be read at ${file}; check the path (relative to the project's folder)`);
    }

    const text = content.toString('utf8');
    if (text.includes('-----BEGIN CERTIFICATE-----')) return text;

    // DER: one binary certificate, checked by parsing it
    try {
      new X509Certificate(content);
    } catch {
      throw new ConfigurationError(`LakesORM: SSL_PATH: ${file} holds no certificate (PEM with -----BEGIN CERTIFICATE-----, or DER)`);
    }
    const lines = content.toString('base64').match(/.{1,64}/g) ?? [];
    return `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----\n`;
  }

  /**
   * CONNECTION_LIMIT from .env (or connection_limit): how many connections a pool keeps open at most;
   * DEFAULT_SIZE when it is not set. Anything but a whole number of 1 or more is a ConfigurationError.
   */
  static size(): number {
    const setting = LakesPool.setting('connectionLimit', 'CONNECTION_LIMIT') ?? process.env.connection_limit;
    if (setting === undefined || setting.trim() === '') return LakesPool.DEFAULT_SIZE;

    const size = Number(setting);
    if (!Number.isInteger(size) || size < 1) {
      throw new ConfigurationError(
        `LakesORM: CONNECTION_LIMIT must be a whole number of connections, 1 or more (it is '${setting}'); `
        + `remove it from .env to use ${LakesPool.DEFAULT_SIZE}`
      );
    }

    return size;
  }

  /**
   * Gives a client taken with connect() back. It goes back open, for the next query; a `broken`
   * one (its ROLLBACK or COMMIT failed, so it may still be inside its transaction) is closed.
   */
  static release(client: LakesTransactionClient, broken: boolean = false): void {
    client.release(broken || undefined);
  }

  // ---- the pool ----

  // the driver's pool: its own, or for a connection the one of the shared pool of DATABASE_URL (opened if it is not yet)
  private driverPool(): DriverPool {
    return this.pool ?? LakesPool.pool(this.primaryUrl(), this.driver).pool!;
  }

  /** Runs one query on an open connection, which goes back to the pool when the query is done. */
  query(sql: string, params: unknown[] = []): Promise<LakesResult | LakesResult[]> {
    return this.driverPool().query(sql, params) as Promise<LakesResult | LakesResult[]>;
  }

  /** A client of its own, for a transaction: give it back with release(). */
  connect(): Promise<LakesTransactionClient> {
    return this.driverPool().connect();
  }

  /** Closes every connection; the pool can't be used after. A connection ends the shared pool of its DATABASE_URL. */
  async end(): Promise<void> {
    if (this.pool) return this.pool.end();
    await LakesPool.get(this.primaryUrl())?.end();
  }

  /** Whether end() was called. */
  get ending(): boolean {
    return this.pool ? this.pool.ending ?? false : LakesPool.get(this.primaryUrl())?.ending ?? false;
  }

  /** How many connections are open, idle and waited for now (for a connection, those of the shared pool; none opened). */
  stats(): LakesPoolStats {
    if (!this.pool) {
      const shared = LakesPool.get(this.primaryUrl());
      if (shared && !shared.ending) return shared.stats();
    }
    return {
      size: this.settings?.size ?? LakesPool.size(),
      waitTime: this.settings?.waitTime ?? LakesPool.waitTime(this.driver || undefined),
      open: this.pool?.totalCount ?? 0,
      idle: this.pool?.idleCount ?? 0,
      waiting: this.pool?.waitingCount ?? 0,
    };
  }

  // ---- the database connection ----

  /**
   * The connection string of the database writes go to: its own for an open pool; for a connection,
   * the write database of database-config.ts in use (required when the project has that file), else DATABASE_URL.
   */
  primaryUrl(): string | undefined {
    if (this.pool) return this.connectionString;
    return LakesPool.writeUrl() ?? this.connectionString;
  }

  /** Where a query runs now: the client of the open DB.transaction() around it, or the shared pool. */
  queryConnection(): LakesPool | LakesTransactionClient {
    if (transactionOperations.getStore()) {
      throw new LakesError(
        "LakesORM: inside tx.addOperation() only c.query() runs in the transaction; a model query, execute(), "
        + "DB.rawQuery() or DB.transaction() would run outside it. Build the query and send it: "
        + "const q = userTable.createQuery().values({ ... }).build(); await c.query(q.sql, q.params)"
      );
    }

    const transaction = transactions.getStore();
    if (!transaction) return LakesPool.pool(this.primaryUrl(), this.driver);

    if (!transaction.open) {
      // after DB.commit() / DB.rollBack(), the code that follows is back on the pool
      if (transaction.manual) return LakesPool.pool(this.primaryUrl(), this.driver);
      throw new LakesError("LakesORM: a query ran after its DB.transaction() ended; await every query inside the callback");
    }

    return transaction.client;
  }

  /**
   * Where a read runs now: the client of the open transaction (a read there must see its writes);
   * the write database when the read follows a write (sticky session); else the replicas first: the next
   * one in turn that is not busy (isBusyReplica(): connections in use and queries queued under REPLICA_BUSY,
   * 60% of its connections). When every replica is busy, the write database, where the read runs in one of
   * its read slots (readSlots(): at most half its connections, the rest kept for writes) or waits for one.
   * A write database of one connection lends none: then the read waits on the least busy replica.
   * With no replica, the write database (the shared pool).
   */
  replicaConnection(): LakesPool | LakesTransactionClient {
    const primary = this.queryConnection();
    if (!(primary instanceof LakesPool)) return primary;
    // sticky session: a read that follows a write goes where the write went
    if (LakesPool.afterWrite()) return primary;

    const replicas = LakesPool.replicaUrls().map((url) => LakesPool.pool(url, this.driver));
    if (replicas.length === 0) return primary;

    // replicas first, in turn: the next one that is not busy
    for (let step = 0; step < replicas.length; step++) {
      const index = (LakesPool.nextRead + step) % replicas.length;
      if (!replicas[index]!.isBusyReplica()) {
        LakesPool.nextRead = (index + 1) % replicas.length;
        return replicas[index]!;
      }
    }

    // every replica is busy: the write database, in its read slots (readRows() runs the read in one)
    if (LakesPool.readSlots(primary.poolSize(), true) > 0) return primary;

    // a write database of one connection keeps it for writes: the read waits on the least busy replica
    return replicas.reduce((least, pool) => (pool.load() < least.load() ? pool : least));
  }

  // ---- the load of a pool, and the connections the write database lends to reads ----

  // queries sent on this pool and not answered yet
  private inFlight = 0;
  // reads running on this pool as the write database, and the reads waiting for one of its read slots
  private readsRunning = 0;
  private readonly readQueue: (() => void)[] = [];

  /** How busy the pool is: its open connections in use plus the queries queued for one, over its size (1 or more: no connection free). */
  load(): number {
    const pg = this.pool;
    const busy = Math.max(this.inFlight, pg ? (pg.totalCount ?? 0) - (pg.idleCount ?? 0) + (pg.waitingCount ?? 0) : 0);
    return busy / this.poolSize();
  }

  /** The share of a replica's connections in use from which it counts as busy: reads go to the next replica, or overflow to the write database. */
  static readonly REPLICA_BUSY = 0.6;

  /** Whether this pool, as a replica, is busy: REPLICA_BUSY (60%) of its connections or more are in use. */
  isBusyReplica(): boolean {
    return this.load() >= LakesPool.REPLICA_BUSY;
  }

  // the size of this pool: its settings, else CONNECTION_LIMIT
  private poolSize(): number {
    return this.settings?.size ?? LakesPool.size();
  }

  /**
   * How many reads the write database runs at once: half of its connections (rounded down), so the other
   * half is always kept for writes. With no replica, reads have nowhere else to go: at least 1.
   */
  static readSlots(size: number, hasReplicas: boolean): number {
    const slots = Math.floor(size / 2);
    return hasReplicas ? slots : Math.max(1, slots);
  }

  // whether `target` is the pool of the write database of database-config.ts (reads there are limited)
  private static isWritePool(target: LakesPool | LakesTransactionClient): target is LakesPool {
    if (!(target instanceof LakesPool) || LakesPool.databaseConfig() === null) return false;
    const url = LakesPool.writeUrl();
    return url !== undefined && LakesPool.get(url) === target;
  }

  /**
   * Runs a read on this pool as the write database, in one of its read slots: when they are all taken,
   * the read waits (up to CONNECTION_WAIT_TIME) instead of taking a connection kept for writes.
   */
  private async inReadSlot<T>(run: () => Promise<T>): Promise<T> {
    const slots = LakesPool.readSlots(this.poolSize(), LakesPool.replicaUrls().length > 0);

    if (this.readsRunning < slots && this.readQueue.length === 0) {
      this.readsRunning++;
    } else {
      // the slot is handed over by the read that ends: readsRunning stays counted for this one
      await new Promise<void>((resolve, reject) => {
        const waitTime = this.settings?.waitTime ?? LakesPool.waitTime(this.driver || undefined);
        let timer: ReturnType<typeof setTimeout> | undefined;
        const take = () => { if (timer) clearTimeout(timer); resolve(); };
        this.readQueue.push(take);
        if (waitTime !== 'infinite') {
          timer = setTimeout(() => {
            const at = this.readQueue.indexOf(take);
            if (at >= 0) this.readQueue.splice(at, 1);
            reject(new ConnectionError(
              `LakesORM: a read waited ${waitTime} s for one of the ${slots} connections the write database lends to reads `
              + `(the other ${this.poolSize() - slots} are kept for writes). Add a read replica, raise CONNECTION_LIMIT, `
              + `or raise CONNECTION_WAIT_TIME`
            ));
          }, waitTime * 1000);
        }
      });
    }

    try {
      return await run();
    } finally {
      const next = this.readQueue.shift();
      if (next) next(); else this.readsRunning--;
    }
  }

  /**
   * Sends one query and returns pg's result: a ConnectionError when PostgreSQL can't be reached,
   * a QueryError (with the SQL, the SQLSTATE code and a readable message) when it rejects the query.
   */
  async sendQuery(sql: string, params: unknown[] = [], connection?: LakesPool | LakesTransactionClient): Promise<LakesResult | LakesResult[]> {
    // anything but a read may write: the reads that follow it go to the write database
    LakesPool.wrote();

    // on the pool, the query runs on one of its open connections, which goes back to the pool for
    // the next query; in a transaction, on the transaction's client
    return this.send(sql, params, connection ?? this.lakesOrm.db);
  }

  // runs one query on a pool or a client, counting it in the pool's inFlight while it runs (what load() reads);
  // a failure becomes a LakesError through failure()
  private async send(sql: string, params: unknown[], target: LakesPool | LakesTransactionClient): Promise<LakesResult | LakesResult[]> {
    const pool = target instanceof LakesPool ? target : undefined;
    if (pool) pool.inFlight++;
    try {
      return await target.query(sql, params);
    } catch (error) {
      throw this.failure(error, target, sql);
    } finally {
      if (pool) pool.inFlight--;
    }
  }

  /**
   * Notes a write (called by sendQuery() for every query but a read): with sticky on, the reads made
   * in the next stickySeconds go to the write database. Nothing for the application to call.
   */
  static wrote(): void {
    LakesPool.lastWrite = Date.now();
  }

  /**
   * Whether a read now follows a write, so goes to the write database: with `sticky` on (database-config.ts,
   * the default), for stickySeconds after the last write; never with `sticky: false`.
   */
  static afterWrite(): boolean {
    if (!LakesPool.stickyReads()) return false;
    return LakesPool.lastWrite > 0 && Date.now() - LakesPool.lastWrite < LakesPool.stickySeconds() * 1000;
  }

  /** Forget the writes made so far; for tests. */
  static forgetWrites(): void {
    LakesPool.lastWrite = 0;
  }

  /** The rows of a query; of its last statement when it has several (CREATE TABLE + CREATE INDEX). */
  async rows<T>(query: BuiltQuery): Promise<T[]> {
    const result = await this.sendQuery(query.sql, query.params);
    const last = Array.isArray(result) ? result[result.length - 1] : result;

    return last?.rows ?? [];
  }

  /** The first row of a query, or null. */
  async firstRow<T>(query: BuiltQuery): Promise<T | null> {
    const rows = await this.rows<T>(query);
    return rows[0] ?? null;
  }

  /**
   * The rows of a read (a SELECT): on a read replica when the project has some (database-config.ts,
   * loaded by the first query), the write database only when they are all busy (replicaConnection()).
   * Inside a transaction, on its client; after a write (sticky session), or with `primary` (usePrimary()),
   * on the write database. On the write database, a read runs in one of its read slots (readSlots()), so
   * the other connections are always free for writes. A read does not make the next reads sticky.
   */
  async readRows<T>(query: BuiltQuery, options: { primary?: boolean } = {}): Promise<T[]> {
    // a read is not a write: it does not make the next reads sticky
    const target = options.primary ? this.lakesOrm.db : this.lakesOrm.read ?? this.lakesOrm.db;
    const send = () => this.send(query.sql, query.params, target);
    const result = LakesPool.isWritePool(target) ? await target.inReadSlot(send) : await send();
    const last = Array.isArray(result) ? result[result.length - 1] : result;

    return last?.rows ?? [];
  }

  /** The first row of a read, or null: see readRows(). */
  async readFirstRow<T>(query: BuiltQuery, options: { primary?: boolean } = {}): Promise<T | null> {
    const rows = await this.readRows<T>(query, options);
    return rows[0] ?? null;
  }

  /**
   * Gives a transaction's client back to the pool, open, for the next query. A `broken` client (its
   * ROLLBACK or COMMIT failed, so it may still be inside the transaction) is closed instead.
   */
  release(client: LakesTransactionClient, broken: boolean = false): void {
    LakesPool.release(client, broken);
  }

  /**
   * The shared pool, also when called inside a DB.transaction(): migrations, TransactionBuilder and
   * the transaction runner take their own client from it.
   */
  sharedPool(): LakesPool {
    // outside a transaction, lakesOrm.db is always the pool
    return transactions.exit(() => this.lakesOrm.db) as LakesPool;
  }

  /** A client of the pool, for a transaction; a failure to connect is a ConnectionError. */
  async connectClient(pool?: LakesPool): Promise<LakesTransactionClient> {
    const target = pool ?? this.sharedPool();

    try {
      return await target.connect();
    } catch (error) {
      throw this.failure(error, target);
    }
  }

  // the LakesError of a failed query or connection, naming the database it was sent to (a replica or a
  // write database of database-config.ts, not DATABASE_URL); a write database that can't be reached
  // gives its place to the next one of database-config.ts
  private failure(error: unknown, target: LakesPool | LakesTransactionClient, sql?: string): unknown {
    const connectionString = target instanceof LakesPool ? target.connectionString ?? this.connectionString : this.connectionString;
    const failure = toLakesOrmError(error, { sql, connectionString });

    if (target instanceof LakesPool && LakesPool.unreachable(failure)) LakesPool.writeFailed(target.connectionString);
    return failure;
  }

  /**
   * The driver codes of a database that can't take writes now: it can't be reached, is shutting down or
   * starting, or is read-only (a primary turned into a standby). A wrong password or a pool whose
   * connections are all busy is not one of them.
   */
  static readonly UNREACHABLE_CODES: readonly string[] = [
    'ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN',
    '57P01', '57P02', '57P03', '25006',
  ];

  // whether `failure` says the database can't take writes now (see UNREACHABLE_CODES)
  private static unreachable(failure: unknown): boolean {
    const code = (failure as { code?: unknown })?.code;
    return failure instanceof LakesError && typeof code === 'string' && LakesPool.UNREACHABLE_CODES.includes(code);
  }

  // the pool and the driver are looked up on every use, so a builder made before MigrationService.close(),
  // before DATABASE_URL was set or before database-config.ts was loaded still works; a missing or
  // unsupported driver is an error at the first query, so that importing a model does not fail
  private connectionFor(): LakesOrm {
    const connection = this;
    const supported = (): void => {
      const driver = connection.driver;
      if (!driver) throw new ConfigurationError(LakesPool.MISSING_DRIVER);
      // any other driver (mysql included) is not supported yet
      if (!LakesPool.DRIVERS.includes(driver)) {
        throw new ConfigurationError(
          `LakesORM: DB_DRIVER '${driver}' is not supported; LakesORM runs on PostgreSQL or SQLite: set DB_DRIVER=pgsql or DB_DRIVER=sqlite`
        );
      }
    };

    return {
      get driver() { return connection.driver; },
      get db() { supported(); return connection.queryConnection(); },
      get read() { supported(); return connection.replicaConnection(); },
    };
  }
}

/**
 * The database configuration of the project, in src/database/lakes/database-config.ts (made by
 * `bun run lakes database --config`):
 *
 *   export default defineDatabaseConfig({
 *     driver: process.env.DB_DRIVER,
 *     appKey: process.env.APP_KEY,
 *     connectionLimit: process.env.CONNECTION_LIMIT,
 *     connectionWaitTime: process.env.CONNECTION_WAIT_TIME,
 *     sslMode: process.env.SSL_MODE,
 *     sslPath: process.env.SSL_PATH,
 *     writes: [{ host: process.env.DB_HOST, port: process.env.DB_PORT, username: ..., password: ..., database: ... }],
 *     replicas: [{ url: process.env.DATABASE_READ_URL }],
 *   });
 *
 * LakesPool loads that file by itself the first time it needs a setting; importing it earlier (in
 * the application's entry file) uses it from then on.
 */
export function defineDatabaseConfig(config: DatabaseConfig): DatabaseConfig {
  LakesPool.useDatabaseConfig(config);
  return config;
}
