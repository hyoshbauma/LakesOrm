import type { LakesResult, LakesTransactionClient } from './driver';

/** How long a query waits for a connection, in seconds, or without a limit. */
export type LakesPoolWaitTime = number | 'infinite';

/** How a LakesPool runs its connections. */
export interface LakesPoolSettings {
  /** DATABASE_URL. */
  connectionString: string;
  /** DB_DRIVER: the driver the pool is for (pgsql or sqlite). */
  driver: string;
  /** How many connections are kept open at most: CONNECTION_LIMIT, 15 when it is not set. */
  size: number;
  /**
   * How long a query waits for a connection (one of the `size` to be free, or the server to accept
   * a new one) before it fails with a ConnectionError, in seconds: CONNECTION_WAIT_TIME ('infinite' when it
   * is not set for pgsql, 5 for sqlite, where it is how long a write waits for a transaction to end).
   */
  waitTime: LakesPoolWaitTime;
  /**
   * SSL_MODE: true, the connections use SSL/TLS (the server's certificate is verified); false, they
   * don't; undefined when it is not set (the driver's default: no SSL, unless the URL has sslmode=...).
   */
  ssl?: boolean;
  /** SSL_PATH: the CA certificate (.pem or .crt) the server's certificate is verified against, as an absolute path; undefined when not set. */
  sslPath?: string;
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

/**
 * The connections a LakesPool runs its queries on: a pg Pool (pgsql), a SqlitePool (sqlite), or a fake
 * one in tests. The counts say how busy it is (left out: 0).
 */
export interface DriverPool {
  query(sql: string, params?: unknown[]): Promise<LakesResult | LakesResult[]>;
  connect(): Promise<LakesTransactionClient>;
  end(): Promise<void>;
  ending?: boolean;
  totalCount?: number;
  idleCount?: number;
  waitingCount?: number;
}

/**
 * A database LakesORM can open pools for (DB_DRIVER): the static side of PostgresPool, SqlitePool and
 * MySqlPool. LakesPool picks one by the driver's name (LakesPool.poolDriver()) and runs every pool through it.
 */
export interface PoolDriver {
  /** Its DB_DRIVER value: pgsql, sqlite, mysql. */
  readonly driver: string;
  /** Its name in messages: PostgreSQL, SQLite, MySQL. */
  readonly label: string;
  /** Whether LakesORM runs on it; a driver not supported yet is a ConfigurationError at the first query. */
  readonly supported: boolean;
  /** How long a query waits for a connection when CONNECTION_WAIT_TIME is not set. */
  readonly defaultWaitTime: LakesPoolWaitTime;
  /** Whether CONNECTION_WAIT_TIME applies to it (otherwise its defaultWaitTime always does). */
  readonly waitTimeSetting: boolean;
  /** One database, never copied: several writes and read replicas are a ConfigurationError (SQLite: one local file). */
  readonly singleDatabase: boolean;
  /** Refuses a connection string that does not go with the driver (a ConfigurationError that says what to set). */
  checkUrl(connectionString: string): void;
  /** The connections of a new pool with these settings. */
  open(settings: LakesPoolSettings): DriverPool;
}
