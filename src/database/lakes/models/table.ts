// table.ts
import { BaseModel } from "./model";
import { RawQueryBuilder } from "../builder/query-raw";
import { TransactionRunner } from "../builder/transaction-runner";
import type { ColumnNames } from "../types/type-db";
import { connections } from "../builder/connection";
import type { LakesPool } from "../builder/lakes-pool";

/** What a model class would declare, for a table queried without one. */
export interface TableOptions<T> {
  /** The primary key column; 'id' unless given. */
  primaryKey?: ColumnNames<T>;
  /** Columns stored encrypted. */
  encryptedColumns?: ColumnNames<T>[];
  /** Id columns stored encrypted (needs APP_KEY). */
  encryptedIds?: ColumnNames<T>[];
  /** Whether updates set updated_at = NOW(); false unless given, since the table may have no such column. */
  timestamps?: boolean;
}

/**
 * A table queried without a model class: what DB.table() returns.
 * It has every query of a model: find(), where(), join(), create(), insert(),
 * insertUsing(), paginate()..., typed by T, the interface of a row.
 */
export class Table<T extends object = Record<string, any>> extends BaseModel<T> {
  constructor(name: string, options: TableOptions<T> = {}) {
    super(name);
    if (options.primaryKey) this.primaryKey = options.primaryKey;
    this.encryptedColumns = options.encryptedColumns ?? [];
    this.encryptedIds = options.encryptedIds ?? [];
    this.timestamps = options.timestamps ?? false;
  }
}

/**
 * Queries without a model:
 *
 *   const vips = await DB.table<User>('users').where('role', 'vip').execute();
 *   await DB.table<User>('users').where('id', 1).update({ role: 'admin' });
 *   await DB.table('sessions').where('expiresAt', '<', new Date()).delete();
 *
 * Without an interface, any column name is accepted and rows are Record<string, any>.
 * DB.rawQuery(sql, params) runs SQL written by hand.
 */
export const DB = {
  table<T extends object = Record<string, any>>(name: string, options?: TableOptions<T>): Table<T> {
    return new Table<T>(name, options);
  },

  /**
   * Run SQL written by hand and return its rows, with camelCase keys:
   *
   *   const totals = await DB.rawQuery<{ userId: number; spent: number }>(
   *     'SELECT user_id, SUM(price) AS spent FROM orders WHERE status = $1 GROUP BY user_id',
   *     ['paid'],
   *   );
   *
   * Put values in `params` ($1, $2, ...), never into the SQL string: a value written into
   * the SQL can change what it does (SQL injection); a parameter cannot.
   * A statement without RETURNING (UPDATE, DELETE, CREATE ...) gives [].
   */
  rawQuery<T = Record<string, any>>(sql: string, params: unknown[] = []): Promise<T[]> {
    return new RawQueryBuilder().run<T>(sql, params);
  },

  /**
   * The connection pool of DATABASE_URL (opened if it is not yet): its settings, and what it is doing.
   *
   *   DB.pool().stats();   // { size: 10, open: 3, idle: 2, waiting: 0 }
   */
  pool(): LakesPool {
    return connections.pool(process.env.DATABASE_URL);
  },

  /**
   * Close every connection and end every pool, for example at the end of a test suite or before a
   * server shuts down. A query made after it opens a new pool.
   *
   *   await DB.disconnect();
   */
  disconnect(): Promise<void> {
    return connections.closeAll();
  },

  /**
   * Run `work` in one transaction and return what it returns:
   *
   *   const order = await DB.transaction(async () => {
   *     const user = await userTable.create({ ... });
   *     return await orderTable.create({ userId: user!.id!, ... });
   *   });
   *
   * Every query made inside `work` (models, DB.table(), DB.rawQuery(), however deep the calls go)
   * runs on the transaction's connection. COMMIT when `work` finishes; ROLLBACK when it throws,
   * and the error is thrown again. A DB.transaction() inside another one is a savepoint: if it
   * throws, only its own queries are undone. Await every query inside `work`.
   */
  transaction<R>(work: () => Promise<R>): Promise<R> {
    return new TransactionRunner().run(work);
  },

  /**
   * Start a transaction by hand: every query made after it, by the code that called it (models,
   * DB.table(), DB.rawQuery(), however deep the calls go), runs in it until DB.commit() or DB.rollBack().
   *
   *   await DB.beginTransaction();
   *   try {
   *     const user = await userTable.create({ ... });
   *     await orderTable.create({ userId: user!.id!, ... });
   *     await DB.commit();
   *   } catch (error) {
   *     await DB.rollBack();
   *     throw error;
   *   }
   *
   * Called again before DB.commit(), it opens a nested level (a savepoint) that the next
   * DB.commit() or DB.rollBack() ends. The connection stays out of the pool until the
   * transaction ends: always reach DB.commit() or DB.rollBack().
   */
  beginTransaction(): Promise<void> {
    return new TransactionRunner().begin();
  },

  /** COMMIT the transaction started by DB.beginTransaction(), or end its innermost nested level. */
  commit(): Promise<void> {
    return new TransactionRunner().commit();
  },

  /**
   * ROLLBACK the transaction started by DB.beginTransaction(), or undo only its innermost nested level.
   * With a point from DB.savePoint(), undo everything since that point; the transaction stays open.
   */
  rollBack(point?: string): Promise<void> {
    return new TransactionRunner().rollBack(point);
  },

  /**
   * Mark a point in the open transaction (a SAVEPOINT) and return its name; DB.rollBack(point)
   * undoes what ran after it and keeps what ran before:
   *
   *   const point = await DB.savePoint();
   *   try { await importRows(); } catch { await DB.rollBack(point); }
   */
  savePoint(): Promise<string> {
    return new TransactionRunner().savePoint();
  },
};
