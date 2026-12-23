// connection.ts
import type { PoolClient, QueryResult } from 'pg';
import { LakesPool, type PgPool } from './lakes-pool';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { BuiltQuery } from '../interfaces/structure';
import type { LakesOrm } from '../interfaces/driver';
import { ConfigurationError, LakesOrmError, toLakesOrmError } from '../errors';
import { warnOnce } from '../logger';

/** The open transaction of the code running now (DB.transaction() or DB.beginTransaction()): its client, while it is open. */
export interface TransactionContext {
  client: PoolClient;
  open: boolean;
  // savepoints made so far (nested transactions, DB.savePoint()), to name the next one
  savepoints: number;
  // opened by DB.beginTransaction(): DB.commit() / DB.rollBack() end it, and queries go back to the pool after
  manual?: boolean;
  // savepoints of the nested DB.beginTransaction() calls still open, innermost last
  levels?: number[];
  // savepoints made by DB.savePoint(), that DB.rollBack(point) can return to
  points?: number[];
}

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

/** @deprecated use LakesPool.DEFAULT_SIZE. */
export const DEFAULT_CONNECTION_LIMIT = LakesPool.DEFAULT_SIZE;

/** One LakesPool per connection string, shared by every connection that uses it. */
export class ConnectionRegistry {
  private readonly pools = new Map<string | undefined, LakesPool>();

  /** The pool of `connectionString`: opened on first use (with the settings of `driver`), and again after it was ended. */
  pool(connectionString?: string, driver: string = 'pgsql'): LakesPool {
    let pool = this.pools.get(connectionString);

    if (!pool || pool.ending) {
      // without DATABASE_URL, pg would quietly try localhost:5432
      if (!connectionString) {
        throw new ConfigurationError(
          "LakesORM: DATABASE_URL is not set. Add it to the project's .env, for example "
          + "DATABASE_URL=postgres://user:password@localhost:5432/my_database"
        );
      }
      pool = LakesPool.open(connectionString, driver);
      this.pools.set(connectionString, pool);
    }

    return pool;
  }

  /** @deprecated use LakesPool.size(). */
  static connectionLimit(): number {
    return LakesPool.size();
  }

  /** The pool registered for `connectionString`, if any (none is opened). */
  get(connectionString?: string): LakesPool | undefined {
    return this.pools.get(connectionString);
  }

  /** Use `pool` for `connectionString`: a pg pool made by the application, or a fake one in tests. */
  set(connectionString: string | undefined, pool: LakesPool | PgPool): void {
    this.pools.set(connectionString, pool instanceof LakesPool ? pool : new LakesPool(pool));
  }

  /** Forget the pool of `connectionString`, without ending it. */
  delete(connectionString?: string): void {
    this.pools.delete(connectionString);
  }

  /** End every pool, so the process can exit; the next query opens a new pool. */
  async closeAll(): Promise<void> {
    const pools = [...this.pools.values()];
    this.pools.clear();
    await Promise.all(pools.filter((pool) => !pool.ending).map((pool) => pool.end()));
  }
}

/** The pools every connection shares. */
export const connections = new ConnectionRegistry();

/**
 * Where the queries of one builder or service run: the client of the open transaction, or the pool
 * of DATABASE_URL. Every query goes through sendQuery(), so a failure comes back as a LakesOrmError.
 */
export class DatabaseConnection {
  /** DB_DRIVER from .env ('' when it is not set); only pgsql is supported. */
  readonly driver: string;
  /** DATABASE_URL when the connection was made. */
  readonly connectionString?: string;
  /** The driver and where queries run; tests replace it with a fake. */
  lakesOrm: LakesOrm;

  constructor(private readonly registry: ConnectionRegistry = connections) {
    this.driver = DatabaseConnection.driverSetting();
    this.connectionString = process.env.DATABASE_URL;
    this.lakesOrm = this.connectionFor(this.driver);
  }

  // DB_DRIVER from .env; DB_CONNECTION, its name up to 0.2.10, is still read, with a warning to rename it
  private static driverSetting(): string {
    const driver = process.env.DB_DRIVER;
    if (driver) return driver;

    const legacy = process.env.DB_CONNECTION;
    if (legacy) {
      warnOnce("LakesORM: DB_CONNECTION is now called DB_DRIVER: rename it in the project's .env (DB_DRIVER=pgsql)");
      return legacy;
    }

    return '';
  }

  /** Where a query runs now: the client of the open DB.transaction() around it, or the pool. */
  queryConnection(): LakesPool | PoolClient {
    if (transactionOperations.getStore()) {
      throw new LakesOrmError(
        "LakesORM: inside tx.addOperation() only c.query() runs in the transaction; a model query, execute(), "
        + "DB.rawQuery() or DB.transaction() would run outside it. Build the query and send it: "
        + "const q = userTable.createQuery().values({ ... }).build(); await c.query(q.sql, q.params)"
      );
    }

    const transaction = transactions.getStore();
    if (!transaction) return this.registry.pool(this.connectionString, this.driver);

    if (!transaction.open) {
      // after DB.commit() / DB.rollBack(), the code that follows is back on the pool
      if (transaction.manual) return this.registry.pool(this.connectionString, this.driver);
      throw new LakesOrmError("LakesORM: a query ran after its DB.transaction() ended; await every query inside the callback");
    }

    return transaction.client;
  }

  /**
   * Sends one query and returns pg's result: a ConnectionError when PostgreSQL can't be reached,
   * a QueryError (with the SQL, the SQLSTATE code and a readable message) when it rejects the query.
   */
  async sendQuery(sql: string, params: unknown[] = [], connection?: LakesPool | PoolClient): Promise<QueryResult | QueryResult[]> {
    const target = connection ?? this.lakesOrm.db;

    // on the pool, the query runs on one of its open connections, which goes back to the pool for
    // the next query; in a transaction, on the transaction's client
    return this.send(target, sql, params);
  }

  /**
   * Gives a transaction's client back to the pool, open, for the next query. A `broken` client (its
   * ROLLBACK or COMMIT failed, so it may still be inside the transaction) is closed instead.
   */
  release(client: PoolClient, broken: boolean = false): void {
    LakesPool.release(client, broken);
  }

  private async send(target: LakesPool | PoolClient, sql: string, params: unknown[]): Promise<QueryResult | QueryResult[]> {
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
          throw new ConfigurationError("LakesORM: DB_DRIVER is not set. Add it to the project's .env: DB_DRIVER=pgsql");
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
