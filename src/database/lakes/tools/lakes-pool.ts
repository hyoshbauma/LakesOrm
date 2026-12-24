// lakes-pool.ts
import { Pool, type PoolClient, type QueryResult } from 'pg';
import { ConfigurationError, LakesError, toLakesOrmError } from './lakes-error';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { TransactionContext } from '../interfaces/transaction';
import type { BuiltQuery } from '../interfaces/structure';
import type { LakesOrm } from '../interfaces/driver';
import type { TableSettings } from '../interfaces/encryption';
import { LakesHydrator } from '../hydrator/lakes-hydrator';
import type { LakesPoolSettings, LakesPoolStats, LakesPoolWaitTime } from '../interfaces/pool';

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

/** The pg Pool calls a LakesPool uses; a pg Pool, or a fake one in tests. */
export type PgPool = Pick<Pool, 'query' | 'connect' | 'end'> & Partial<Pick<Pool, 'ending' | 'totalCount' | 'idleCount' | 'waitingCount'>>;

/**
 * How LakesORM reaches the database: the connection pools and every query sent on them.
 *
 * Made with no arguments (`new LakesPool()`), it is a database connection: the one each builder,
 * model and service holds. It reads DATABASE_URL and DB_DRIVER from .env when it is made, and sends
 * every query (sendQuery(), rows(), firstRow()) on the shared pool of DATABASE_URL, or on the client
 * of the open transaction. Made with a pg pool (LakesPool.open()), it is that pool.
 *
 * A pool decides everything about connections:
 * - Pool size: up to CONNECTION_LIMIT connections are open at once (10 by default); a query made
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
 */
export class LakesPool {
  /** The open pools, one per connection string. */
  private static readonly pools = new Map<string | undefined, LakesPool>();

  /** How many connections a pool keeps open when CONNECTION_LIMIT is not set. */
  static readonly DEFAULT_SIZE = 10;

  /** How long a query waits for a connection by default, per driver (DB_DRIVER), in seconds. */
  static readonly DEFAULT_WAIT_TIME: Readonly<Record<string, LakesPoolWaitTime>> = { pgsql: 'infinite', mysql: 10 };

  /** The drivers whose wait time can be set with CONNECTION_WAIT_TIME. */
  static readonly WAIT_TIME_DRIVERS: readonly string[] = ['pgsql'];

  /** DB_DRIVER from .env when it was made ('' when it is not set), or the driver of its settings; only pgsql is supported. */
  readonly driver: string;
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
    private readonly pool?: PgPool,
    readonly settings?: LakesPoolSettings,
    readonly hydrator: LakesHydrator = new LakesHydrator(),
  ) {
    this.driver = settings?.driver ?? LakesPool.driver();
    this.connectionString = settings?.connectionString ?? process.env.DATABASE_URL;
    this.lakesOrm = this.connectionFor(this.driver);
  }

  /** The error of a missing DATABASE_URL (without it, pg would quietly try localhost:5432). */
  static readonly MISSING_URL = "LakesORM: DATABASE_URL is not set. Add it to the project's .env, for example "
    + "DATABASE_URL=postgres://user:password@localhost:5432/my_database";

  /** The error of a missing DB_DRIVER. */
  static readonly MISSING_DRIVER = "LakesORM: DB_DRIVER is not set. Add it to the project's .env: DB_DRIVER=pgsql";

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
  static set(connectionString: string | undefined, pool: LakesPool | PgPool): void {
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

  /** DB_DRIVER from .env ('' when it is not set). */
  static driver(): string {
    return process.env.DB_DRIVER ?? '';
  }

  /**
   * The settings of the pool of DATABASE_URL, for the driver of DB_DRIVER: those of the open pool,
   * or the ones it gets when the first query opens it. No pool is opened, so it works with every
   * driver.
   *
   *   LakesPool.settings();   // { connectionString, driver: 'pgsql', size: 10, waitTime: 'infinite', ... }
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
   *   LakesPool.stats();   // { size: 10, waitTime: 'infinite', open: 3, idle: 2, waiting: 0 }
   */
  static stats(): LakesPoolStats {
    const { connectionString, driver } = LakesPool.environment();
    const pool = LakesPool.get(connectionString);

    if (pool && !pool.ending) return pool.stats();

    const { size, waitTime } = LakesPool.settingsFor(connectionString, driver);
    return { size, waitTime, open: 0, idle: 0, waiting: 0 };
  }

  // DATABASE_URL and DB_DRIVER from .env; a ConfigurationError when one is missing
  private static environment(): { connectionString: string; driver: string } {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new ConfigurationError(LakesPool.MISSING_URL);

    const driver = LakesPool.driver();
    if (!driver) throw new ConfigurationError(LakesPool.MISSING_DRIVER);

    return { connectionString, driver };
  }

  /** A new pool for `connectionString`, with the settings of .env. */
  static open(connectionString: string, driver: string = 'pgsql'): LakesPool {
    LakesPool.checkUrl(connectionString);
    const settings = LakesPool.settingsFor(connectionString, driver);

    return new LakesPool(new Pool({
      connectionString: settings.connectionString,
      max: settings.size,
      // pg counts in milliseconds, and 0 is its 'no limit'
      connectionTimeoutMillis: settings.waitTime === 'infinite' ? 0 : Math.round(settings.waitTime * 1000),
      // 0: an idle connection is never closed for being idle (pg closes it after 10 s by default)
      idleTimeoutMillis: settings.stayOpen ? 0 : 10_000,
      keepAlive: settings.keepAlive,
      allowExitOnIdle: settings.exitWhenIdle,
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

  /** The settings a pool for `connectionString` gets from .env. */
  static settingsFor(connectionString: string, driver: string = 'pgsql'): LakesPoolSettings {
    return {
      connectionString,
      driver,
      size: LakesPool.size(),
      waitTime: LakesPool.waitTime(driver),
      stayOpen: true,
      keepAlive: true,
      exitWhenIdle: true,
    };
  }

  /**
   * How long a query waits for a connection with `driver`, in seconds. For pgsql, CONNECTION_WAIT_TIME
   * from .env: 'infinite', or a number of seconds above 0 (30, 2.5); 'infinite' when it is not set.
   * For mysql, always 10. Anything else in CONNECTION_WAIT_TIME is a ConfigurationError.
   */
  /** The longest CONNECTION_WAIT_TIME, in seconds: the longest timer JavaScript runs (2^31 - 1 ms, about 24.8 days). */
  static readonly MAX_WAIT_TIME = 2_147_483.647;

  static waitTime(driver: string = 'pgsql'): LakesPoolWaitTime {
    const fallback = LakesPool.DEFAULT_WAIT_TIME[driver] ?? LakesPool.DEFAULT_WAIT_TIME.pgsql!;
    if (!LakesPool.WAIT_TIME_DRIVERS.includes(driver)) return fallback;

    const setting = process.env.CONNECTION_WAIT_TIME ?? process.env.connection_wait_time;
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
   * CONNECTION_LIMIT from .env (or connection_limit): how many connections a pool keeps open at most;
   * DEFAULT_SIZE when it is not set. Anything but a whole number of 1 or more is a ConfigurationError.
   */
  static size(): number {
    const setting = process.env.CONNECTION_LIMIT ?? process.env.connection_limit;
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
  static release(client: PoolClient, broken: boolean = false): void {
    client.release(broken || undefined);
  }

  // ---- the pool ----

  // the pg pool: its own, or for a connection the one of the shared pool of DATABASE_URL (opened if it is not yet)
  private pgPool(): PgPool {
    return this.pool ?? LakesPool.pool(this.connectionString, this.driver).pool!;
  }

  /** Runs one query on an open connection, which goes back to the pool when the query is done. */
  query(sql: string, params: unknown[] = []): Promise<QueryResult | QueryResult[]> {
    return this.pgPool().query(sql, params) as Promise<QueryResult | QueryResult[]>;
  }

  /** A client of its own, for a transaction: give it back with release(). */
  connect(): Promise<PoolClient> {
    return this.pgPool().connect();
  }

  /** Closes every connection; the pool can't be used after. A connection ends the shared pool of its DATABASE_URL. */
  async end(): Promise<void> {
    if (this.pool) return this.pool.end();
    await LakesPool.get(this.connectionString)?.end();
  }

  /** Whether end() was called. */
  get ending(): boolean {
    return this.pool ? this.pool.ending ?? false : LakesPool.get(this.connectionString)?.ending ?? false;
  }

  /** How many connections are open, idle and waited for now (for a connection, those of the shared pool; none opened). */
  stats(): LakesPoolStats {
    if (!this.pool) {
      const shared = LakesPool.get(this.connectionString);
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

  /** Where a query runs now: the client of the open DB.transaction() around it, or the shared pool. */
  queryConnection(): LakesPool | PoolClient {
    if (transactionOperations.getStore()) {
      throw new LakesError(
        "LakesORM: inside tx.addOperation() only c.query() runs in the transaction; a model query, execute(), "
        + "DB.rawQuery() or DB.transaction() would run outside it. Build the query and send it: "
        + "const q = userTable.createQuery().values({ ... }).build(); await c.query(q.sql, q.params)"
      );
    }

    const transaction = transactions.getStore();
    if (!transaction) return LakesPool.pool(this.connectionString, this.driver);

    if (!transaction.open) {
      // after DB.commit() / DB.rollBack(), the code that follows is back on the pool
      if (transaction.manual) return LakesPool.pool(this.connectionString, this.driver);
      throw new LakesError("LakesORM: a query ran after its DB.transaction() ended; await every query inside the callback");
    }

    return transaction.client;
  }

  /**
   * Sends one query and returns pg's result: a ConnectionError when PostgreSQL can't be reached,
   * a QueryError (with the SQL, the SQLSTATE code and a readable message) when it rejects the query.
   */
  async sendQuery(sql: string, params: unknown[] = [], connection?: LakesPool | PoolClient): Promise<QueryResult | QueryResult[]> {
    // on the pool, the query runs on one of its open connections, which goes back to the pool for
    // the next query; in a transaction, on the transaction's client
    const target = connection ?? this.lakesOrm.db;

    try {
      return await target.query(sql, params);
    } catch (error) {
      throw toLakesOrmError(error, { sql, connectionString: this.connectionString });
    }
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
   * Gives a transaction's client back to the pool, open, for the next query. A `broken` client (its
   * ROLLBACK or COMMIT failed, so it may still be inside the transaction) is closed instead.
   */
  release(client: PoolClient, broken: boolean = false): void {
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
  async connectClient(pool: LakesPool = this.sharedPool()): Promise<PoolClient> {
    try {
      return await pool.connect();
    } catch (error) {
      throw toLakesOrmError(error, { connectionString: this.connectionString });
    }
  }

  // the pool is looked up on every use, so a builder made before MigrationService.close()
  // or before DATABASE_URL was set still works
  private connectionFor(driver: string): LakesOrm {
    const connection = this;

    if (!driver) {
      return {
        driver,
        get db(): never {
          throw new ConfigurationError(LakesPool.MISSING_DRIVER);
        },
      };
    }

    if (driver == 'pgsql') {
      return {
        driver,
        get db() { return connection.queryConnection(); },
      };
    }

    // any other driver (mysql included) is not supported yet: the error comes with the first query,
    // so that importing a model does not fail
    return {
      driver,
      get db(): never {
        throw new ConfigurationError(
          `LakesORM: DB_DRIVER '${driver}' is not supported; LakesORM runs on PostgreSQL: set DB_DRIVER=pgsql or remove it`
        );
      },
    };
  }
}
