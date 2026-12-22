// table.ts
import { BaseModel } from "./model";
import { RawQueryBuilder } from "../builder/query-raw";
import { TransactionRunner } from "../builder/transaction-runner";
import type { ColumnNames } from "../types/type-db";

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
};
