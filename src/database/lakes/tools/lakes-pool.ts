// lakes-pool.ts
import { Pool, type PoolClient, type QueryResult } from 'pg';
import { ConfigurationError } from './lakes-error';
import type { LakesPoolSettings, LakesPoolStats, LakesPoolWaitTime } from '../interfaces/pool';

/** The pg Pool calls a LakesPool uses; a pg Pool, or a fake one in tests. */
export type PgPool = Pick<Pool, 'query' | 'connect' | 'end'> & Partial<Pick<Pool, 'ending' | 'totalCount' | 'idleCount' | 'waitingCount'>>;

/**
 * The connection pool of one DATABASE_URL. It decides everything about connections:
 * - Pool size: up to CONNECTION_LIMIT connections are open at once (10 by default); a query made
 *   while they are all busy waits for one to be free.
 * - Wait time: how long a query waits for a connection before it fails, in seconds:
 *   CONNECTION_WAIT_TIME for pgsql ('infinite' by default), 10 seconds for mysql.
 * - Reuse: a query borrows an open connection and gives it back as soon as it is done.
 * - Staying open: idle connections are kept open, with TCP keep-alive, ready for the next query,
 *   and they don't keep a script running once its work is done.
 * - Giving back: a transaction's client goes back open, unless it may still be inside its
 *   transaction (its ROLLBACK or COMMIT failed): then it is closed.
 * It also keeps the open pools, one per connection string, shared by every query:
 * LakesPool.pool(), get(), set(), delete() and closeAll().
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

  /**
   * @param pool The pg pool, made by LakesPool.open(); a fake one in tests.
   * @param settings How it was made (undefined for a pool made elsewhere).
   */
  constructor(
    private readonly pool: PgPool,
    readonly settings?: LakesPoolSettings,
  ) {}

  /** The error of a missing DATABASE_URL (without it, pg would quietly try localhost:5432). */
  static readonly MISSING_URL = "LakesORM: DATABASE_URL is not set. Add it to the project's .env, for example "
    + "DATABASE_URL=postgres://user:password@localhost:5432/my_database";

  /** The error of a missing DB_DRIVER. */
  static readonly MISSING_DRIVER = "LakesORM: DB_DRIVER is not set. Add it to the project's .env: DB_DRIVER=pgsql";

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

  /** Runs one query on an open connection, which goes back to the pool when the query is done. */
  query(sql: string, params: unknown[] = []): Promise<QueryResult | QueryResult[]> {
    return this.pool.query(sql, params) as Promise<QueryResult | QueryResult[]>;
  }

  /** A client of its own, for a transaction: give it back with LakesPool.release(). */
  connect(): Promise<PoolClient> {
    return this.pool.connect();
  }

  /** Closes every connection; the pool can't be used after. */
  end(): Promise<void> {
    return this.pool.end();
  }

  /** Whether end() was called. */
  get ending(): boolean {
    return this.pool.ending ?? false;
  }

  /** How many connections are open, idle and waited for now. */
  stats(): LakesPoolStats {
    return {
      size: this.settings?.size ?? LakesPool.size(),
      waitTime: this.settings?.waitTime ?? LakesPool.waitTime(),
      open: this.pool.totalCount ?? 0,
      idle: this.pool.idleCount ?? 0,
      waiting: this.pool.waitingCount ?? 0,
    };
  }
}
