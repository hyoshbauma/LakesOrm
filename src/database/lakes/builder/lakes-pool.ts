// lakes-pool.ts
import { Pool, type PoolClient, type QueryResult } from 'pg';
import { ConfigurationError } from '../errors';

/** How long a query waits for a connection, in seconds, or without a limit. */
export type LakesPoolWaitTime = number | 'infinite';

/** How a LakesPool runs its connections. */
export interface LakesPoolSettings {
  /** DATABASE_URL. */
  connectionString: string;
  /** How many connections are kept open at most: CONNECTION_LIMIT, 10 when it is not set. */
  size: number;
  /**
   * How long a query waits for a connection (one of the `size` to be free, or the server to accept
   * a new one) before it fails with a ConnectionError, in seconds: CONNECTION_WAIT_TIME for pgsql
   * ('infinite' when it is not set); 10 seconds for mysql.
   */
  waitTime: LakesPoolWaitTime;
  /** Idle connections stay open for the next query instead of being closed after a while. */
  stayOpen: boolean;
  /** TCP keep-alive on every connection, so the network does not drop an idle one on the way. */
  keepAlive: boolean;
  /** The open connections do not keep a script running once its work is done. */
  exitWhenIdle: boolean;
}

/** What a pool is doing now. */
export interface LakesPoolStats {
  /** How many connections it keeps open at most. */
  size: number;
  /** How long a query waits for a connection. */
  waitTime: LakesPoolWaitTime;
  /** Connections open now, busy or idle. */
  open: number;
  /** Open connections waiting for a query. */
  idle: number;
  /** Queries waiting for a connection because all of them are busy. */
  waiting: number;
}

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
 */
export class LakesPool {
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

  /** A new pool for `connectionString`, with the settings of .env. */
  static open(connectionString: string, driver: string = 'pgsql'): LakesPool {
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

  /** The settings a pool for `connectionString` gets from .env. */
  static settingsFor(connectionString: string, driver: string = 'pgsql'): LakesPoolSettings {
    return {
      connectionString,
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
