// query-mutations.ts
// The write builders a model hands out: createQuery(), insertQuery(), updateQuery(),
// upsertQuery(), deleteQuery() and insertUsingQuery(). Each has build(), which returns
// the SQL and its parameters, and execute(), which runs it.
import type { BuiltQuery } from "../interfaces/structure";
import type { ColumnNames, ValueOperator, Writable, WritableKeys } from "../types/type-db";
import type { UpdateValues } from "./column-ref";
import { LakesPool } from "../tools/lakes-pool";
import type { LakesHydrator } from "../hydrator/lakes-hydrator";
import type { LakesOrm } from "../interfaces/driver";
import { QueryBuilder } from "./query-builder";
import { LakesError } from "../tools/lakes-error";
import type { SelectSource } from '../interfaces/structure';


// the attributes of a row that are set: undefined ones are left out, so the column keeps its DEFAULT
function definedOnly(row: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined));
}

// the VALUES of several rows: every column any row sets; a row that leaves one out gets its DEFAULT
function rowValues(rows: Record<string, unknown>[]): { columns: string[]; values: string; params: unknown[] } {
  const columns = [...new Set(rows.flatMap(row => Object.keys(row)))];
  const params: unknown[] = [];

  const values = rows.map(row => {
    const cells = columns.map(column => {
      if (!(column in row)) return 'DEFAULT';
      params.push(row[column]);
      return `$${params.length}`;
    });
    return `(${cells.join(', ')})`;
  }).join(', ');

  return { columns, values, params };
}


/** INSERT one row and return it: `userTable.createQuery().values({ ... }).execute()`. */
export class CreateBuilder<T extends object> {
  private tableName: string;
  private data: Record<string, unknown> = {};

  // the table's settings, read by the hydrator on every use: the encrypted columns and ids (snake_case),
  // and whether an update sets updated_at = NOW()
  protected encryptedColumns: string[] = [];
  protected encryptedIds: string[] = [];
  protected touchesUpdatedAt: boolean = true;

  /** Where queries run (the pool, or the open transaction), with the hydrator of this table. */
  protected readonly connection = LakesPool.connection(() => ({ values: this.encryptedColumns, ids: this.encryptedIds, table: this.tableName }));

  /** Names, rows, encryption and the checks of what goes into the SQL. */
  protected get hydrator(): LakesHydrator { return this.connection.hydrator; }

  /** The driver and where queries run (tests replace it with a fake). */
  protected get lakesOrm(): LakesOrm { return this.connection.lakesOrm; }
  protected set lakesOrm(lakesOrm: LakesOrm) { this.connection.lakesOrm = lakesOrm; }

  /** DB_DRIVER from .env when the builder was made. */
  get driver(): string { return this.connection.driver; }

  withTimestamps(on: boolean): this {
    this.touchesUpdatedAt = on;
    return this;
  }

  withEncryptedIds(columns: string[]): this {
    this.encryptedIds = columns.map((column) => this.hydrator.camelToSnakeCase(column));
    return this;
  }

  constructor(table: string, encryptedColumns: string[]) {
    this.tableName = this.hydrator.sqlName(table, 'table');
    this.encryptedColumns = encryptedColumns.map(column => this.hydrator.camelToSnakeCase(column));
  }

  /** One column's value. */
  set<K extends keyof T & string>(column: K, value: T[K]): this {
    this.data[column] = value;
    return this;
  }

  /** Several columns' values; later calls add to earlier ones. */
  values(data: Partial<T>): this {
    this.data = { ...this.data, ...data };
    return this;
  }

  build(): BuiltQuery {
    // the database cannot generate an encrypted id: it is generated here, once, so build() is repeatable
    if (this.encryptedIds.includes('id') && this.data.id == null) this.data.id = this.hydrator.newId();

    // encrypted columns and ids are encrypted here, like in every other write
    const row: Record<string, unknown> = this.hydrator.convertKeysToSnakeCase(definedOnly(this.data));
    const columns = Object.keys(row);

    if (columns.length === 0) {
      return { sql: `INSERT INTO ${this.tableName} DEFAULT VALUES RETURNING *`, params: [] };
    }

    const placeholders = columns.map((_, i) => `$${i + 1}`);

    return {
      sql: `INSERT INTO ${this.tableName} (${columns.join(', ')}) VALUES (${placeholders.join(', ')}) RETURNING *`,
      params: Object.values(row),
    };
  }

  /** Runs the INSERT: the new row, or null. */
  async execute(): Promise<T | null> {
    const row = await this.connection.firstRow<Record<string, unknown>>(this.build());

    return row == null ? null : this.hydrator.hydrate(row) as T;
  }
}


/** INSERT several rows in one statement and return them: `orderTable.insertQuery().values([...]).execute()`. */
export class InsertBuilder<T extends object> {
  private tableName: string;
  private rows: T[] = [];

  // the table's settings, read by the hydrator on every use: the encrypted columns and ids (snake_case),
  // and whether an update sets updated_at = NOW()
  protected encryptedColumns: string[] = [];
  protected encryptedIds: string[] = [];
  protected touchesUpdatedAt: boolean = true;

  /** Where queries run (the pool, or the open transaction), with the hydrator of this table. */
  protected readonly connection = LakesPool.connection(() => ({ values: this.encryptedColumns, ids: this.encryptedIds, table: this.tableName }));

  /** Names, rows, encryption and the checks of what goes into the SQL. */
  protected get hydrator(): LakesHydrator { return this.connection.hydrator; }

  /** The driver and where queries run (tests replace it with a fake). */
  protected get lakesOrm(): LakesOrm { return this.connection.lakesOrm; }
  protected set lakesOrm(lakesOrm: LakesOrm) { this.connection.lakesOrm = lakesOrm; }

  /** DB_DRIVER from .env when the builder was made. */
  get driver(): string { return this.connection.driver; }

  withTimestamps(on: boolean): this {
    this.touchesUpdatedAt = on;
    return this;
  }

  withEncryptedIds(columns: string[]): this {
    this.encryptedIds = columns.map((column) => this.hydrator.camelToSnakeCase(column));
    return this;
  }

  constructor(table: string, encryptedColumns: string[]) {
    this.tableName = this.hydrator.sqlName(table, 'table');
    this.encryptedColumns = encryptedColumns.map(column => this.hydrator.camelToSnakeCase(column));
  }

  /** The rows to insert. */
  values(rows: T[]): this {
    this.rows = rows;
    return this;
  }

  build(): BuiltQuery {
    if (this.rows.length === 0) {
      throw new LakesError("LakesORM: insertQuery() needs at least one row in values()");
    }

    // encrypted ids are generated once, so build() is repeatable
    this.rows = this.hydrator.withIds(this.rows);

    const rows = this.rows.map(row => this.hydrator.convertKeysToSnakeCase(definedOnly(row)) as Record<string, unknown>);
    const { columns, values, params } = rowValues(rows);

    return {
      sql: `INSERT INTO ${this.tableName} (${columns.join(', ')}) VALUES ${values} RETURNING *`,
      params,
    };
  }

  /** Runs the INSERT: the new rows. */
  async execute(): Promise<T[]> {
    const rows = await this.connection.rows<Record<string, unknown>>(this.build());

    return this.hydrator.hydrate(rows) as T[];
  }
}


/**
 * INSERT several rows; a row that conflicts on the conflictOn() columns (a unique
 * constraint) updates the doUpdateSet() columns of the existing row instead.
 * Without doUpdateSet(), every inserted column but id is updated.
 */
export class UpsertQueryBuilder<T extends object> {
  private tableName: string;
  private rows: T[] = [];
  private conflictColumns: string[] = [];
  private updateColumns: string[] = [];

  // the table's settings, read by the hydrator on every use: the encrypted columns and ids (snake_case),
  // and whether an update sets updated_at = NOW()
  protected encryptedColumns: string[] = [];
  protected encryptedIds: string[] = [];
  protected touchesUpdatedAt: boolean = true;

  /** Where queries run (the pool, or the open transaction), with the hydrator of this table. */
  protected readonly connection = LakesPool.connection(() => ({ values: this.encryptedColumns, ids: this.encryptedIds, table: this.tableName }));

  /** Names, rows, encryption and the checks of what goes into the SQL. */
  protected get hydrator(): LakesHydrator { return this.connection.hydrator; }

  /** The driver and where queries run (tests replace it with a fake). */
  protected get lakesOrm(): LakesOrm { return this.connection.lakesOrm; }
  protected set lakesOrm(lakesOrm: LakesOrm) { this.connection.lakesOrm = lakesOrm; }

  /** DB_DRIVER from .env when the builder was made. */
  get driver(): string { return this.connection.driver; }

  withTimestamps(on: boolean): this {
    this.touchesUpdatedAt = on;
    return this;
  }

  withEncryptedIds(columns: string[]): this {
    this.encryptedIds = columns.map((column) => this.hydrator.camelToSnakeCase(column));
    return this;
  }

  constructor(table: string, encryptedColumns: string[]) {
    this.tableName = this.hydrator.sqlName(table, 'table');
    this.encryptedColumns = encryptedColumns.map(column => this.hydrator.camelToSnakeCase(column));
  }

  /** The rows to insert. Give every row the same columns: on a conflict, a column a row leaves out is updated to its DEFAULT. */
  values(rows: T[]): this {
    this.rows = rows;
    return this;
  }

  /** The columns of the unique constraint a conflict is detected on. */
  conflictOn(...columns: ColumnNames<T>[]): this {
    this.conflictColumns = columns.map(column => this.hydrator.sqlName(column));
    return this;
  }

  /** The columns a conflicting row takes from the new one. */
  doUpdateSet(...columns: ColumnNames<T>[]): this {
    this.updateColumns = columns.map(column => this.hydrator.sqlName(column));
    return this;
  }

  build(): BuiltQuery {
    if (this.rows.length === 0) {
      throw new LakesError("LakesORM: upsertQuery() needs at least one row in values()");
    }
    if (this.conflictColumns.length === 0) {
      throw new LakesError("LakesORM: upsertQuery() needs the conflictOn() columns");
    }

    this.rows = this.hydrator.withIds(this.rows);

    const rows = this.rows.map(row => this.hydrator.convertKeysToSnakeCase(definedOnly(row)) as Record<string, unknown>);
    const { columns, values, params } = rowValues(rows);

    // the existing row keeps its id; updated_at is set to NOW() once, when the model keeps it
    const updated = (this.updateColumns.length > 0 ? this.updateColumns : columns.filter(column => column !== 'id'))
      .filter(column => !this.touchesUpdatedAt || column !== 'updated_at')
      .map(column => `${column} = EXCLUDED.${column}`);
    if (this.touchesUpdatedAt) updated.push('updated_at = NOW()');

    // nothing to update (every inserted column is the id): a conflicting row is kept as it is
    const onConflict = updated.length > 0 ? `DO UPDATE SET ${updated.join(', ')}` : 'DO NOTHING';

    return {
      sql: `INSERT INTO ${this.tableName} (${columns.join(', ')}) VALUES ${values}`
        + ` ON CONFLICT (${this.conflictColumns.join(', ')}) ${onConflict} RETURNING *`,
      params,
    };
  }

  /** Runs the upsert: the inserted and updated rows. */
  async execute(): Promise<T[]> {
    const rows = await this.connection.rows<Record<string, unknown>>(this.build());

    return this.hydrator.hydrate(rows) as T[];
  }
}


/**
 * The conditions of updateQuery() and deleteQuery(): the same where(), whereIn(),
 * whereNull() and whereNotNull() as a SELECT, kept by a query of the table.
 * Without any of them the statement would touch every row, so build() refuses
 * unless all() says that is meant.
 */
abstract class FilteredWrite<T extends object> {
  protected tableName: string;
  protected readonly query: QueryBuilder<T>;
  private filtered = false;
  private everyRow = false;

  // the table's settings, read by the hydrator on every use: the encrypted columns and ids (snake_case),
  // and whether an update sets updated_at = NOW()
  protected encryptedColumns: string[] = [];
  protected encryptedIds: string[] = [];
  protected touchesUpdatedAt: boolean = true;

  /** Where queries run (the pool, or the open transaction), with the hydrator of this table. */
  protected readonly connection = LakesPool.connection(() => ({ values: this.encryptedColumns, ids: this.encryptedIds, table: this.tableName }));

  /** Names, rows, encryption and the checks of what goes into the SQL. */
  protected get hydrator(): LakesHydrator { return this.connection.hydrator; }

  /** The driver and where queries run (tests replace it with a fake). */
  protected get lakesOrm(): LakesOrm { return this.connection.lakesOrm; }
  protected set lakesOrm(lakesOrm: LakesOrm) { this.connection.lakesOrm = lakesOrm; }

  /** DB_DRIVER from .env when the builder was made. */
  get driver(): string { return this.connection.driver; }

  constructor(table: string, encryptedColumns: string[], private readonly statement: 'updateQuery' | 'deleteQuery') {
    this.tableName = this.hydrator.sqlName(table, 'table');
    this.encryptedColumns = encryptedColumns.map(column => this.hydrator.camelToSnakeCase(column));
    this.query = new QueryBuilder<T>(table, encryptedColumns);
  }

  // the query that keeps the conditions encrypts ids and sets updated_at the same way
  withEncryptedIds(columns: string[]): this {
    this.query.withEncryptedIds(columns);
    this.encryptedIds = columns.map((column) => this.hydrator.camelToSnakeCase(column));
    return this;
  }

  withTimestamps(on: boolean): this {
    this.query.withTimestamps(on);
    this.touchesUpdatedAt = on;
    return this;
  }

  /** where('status', 'paid') means where('status', '=', 'paid'). */
  where<K extends ColumnNames<T>>(column: K, value: T[K]): this;
  where<K extends ColumnNames<T>>(column: K, operator: ValueOperator, value: T[K]): this;
  where(...args: unknown[]): this {
    (this.query.where as (...args: unknown[]) => unknown).apply(this.query, args);
    this.filtered = true;
    return this;
  }

  /** WHERE column IN (...); an empty list matches no row. */
  whereIn<K extends ColumnNames<T>>(column: K, values: T[K][]): this {
    this.query.whereIn(column, values as never[]);
    this.filtered = true;
    return this;
  }

  whereNull<K extends ColumnNames<T>>(column: K): this {
    this.query.whereNull(column);
    this.filtered = true;
    return this;
  }

  whereNotNull<K extends ColumnNames<T>>(column: K): this {
    this.query.whereNotNull(column);
    this.filtered = true;
    return this;
  }

  /** Every row of the table: needed to run without where(). */
  all(): this {
    this.everyRow = true;
    return this;
  }

  protected checkFiltered(): void {
    if (!this.filtered && !this.everyRow) {
      throw new LakesError(`LakesORM: ${this.statement}() without where() would change every row of ${this.tableName}; call all() if that is meant`);
    }
  }
}


/** UPDATE the rows that match: `orderTable.updateQuery().set({ status: 'paid' }).where('id', 3).execute()`. */
export class UpdateBuilder<T extends object> extends FilteredWrite<T> {
  private updates: Record<string, unknown> = {};

  constructor(table: string, encryptedColumns: string[]) {
    super(table, encryptedColumns, 'updateQuery');
  }

  /** One column's new value, or several: set('status', 'paid'), set({ status: 'paid', price: 10 }). */
  set<K extends WritableKeys<T> & string>(column: K, value: UpdateValues<T, T>[K]): this;
  set(values: UpdateValues<T, T>): this;
  set(columnOrValues: string | object, value?: unknown): this {
    const values = typeof columnOrValues === 'string' ? { [columnOrValues]: value } : columnOrValues;
    this.updates = { ...this.updates, ...values };
    return this;
  }

  build(): BuiltQuery {
    this.checkFiltered();
    return this.query.buildUpdate(this.updates, true);
  }

  /** Runs the UPDATE: the updated rows. */
  async execute(): Promise<T[]> {
    const rows = await this.connection.rows<Record<string, unknown>>(this.build());

    return this.hydrator.hydrate(rows) as T[];
  }
}


/** DELETE the rows that match: `orderTable.deleteQuery().where('status', 'cancelled').execute()`. */
export class DeleteQueryBuilder<T extends object> extends FilteredWrite<T> {

  constructor(table: string, encryptedColumns: string[] = []) {
    super(table, encryptedColumns, 'deleteQuery');
  }

  build(): BuiltQuery {
    this.checkFiltered();
    return this.query.buildDelete(true);
  }

  /** Runs the DELETE: the number of rows deleted. */
  async execute(): Promise<number> {
    const query = this.build();
    const result = await this.connection.sendQuery(query.sql, query.params) as { rowCount?: number | null };

    return result.rowCount ?? 0;
  }
}


/**
 * INSERT INTO table (columns) SELECT ...: the rows another query selects.
 * The selected columns go, in order, into columns(); values() adds the same
 * constants to every row, sent as parameters.
 *
 *   orderTable.insertUsingQuery()
 *     .columns(['userId', 'total'])
 *     .from(userTable.select('id', 'credit').where('role', 'vip'))
 *     .values({ status: 'pending' })
 *     .execute();
 *
 * The model's insertUsing() runs this, and also checks at compile time that the
 * selected columns have the types of the columns they go into.
 */
export class InsertUsingBuilder<T extends object> {
  private tableName: string;
  private targetColumns: string[] = [];
  private source?: SelectSource;
  private constants: Record<string, unknown> = {};

  // the table's settings, read by the hydrator on every use: the encrypted columns and ids (snake_case),
  // and whether an update sets updated_at = NOW()
  protected encryptedColumns: string[] = [];
  protected encryptedIds: string[] = [];
  protected touchesUpdatedAt: boolean = true;

  /** Where queries run (the pool, or the open transaction), with the hydrator of this table. */
  protected readonly connection = LakesPool.connection(() => ({ values: this.encryptedColumns, ids: this.encryptedIds, table: this.tableName }));

  /** Names, rows, encryption and the checks of what goes into the SQL. */
  protected get hydrator(): LakesHydrator { return this.connection.hydrator; }

  /** The driver and where queries run (tests replace it with a fake). */
  protected get lakesOrm(): LakesOrm { return this.connection.lakesOrm; }
  protected set lakesOrm(lakesOrm: LakesOrm) { this.connection.lakesOrm = lakesOrm; }

  /** DB_DRIVER from .env when the builder was made. */
  get driver(): string { return this.connection.driver; }

  withTimestamps(on: boolean): this {
    this.touchesUpdatedAt = on;
    return this;
  }

  withEncryptedIds(columns: string[]): this {
    this.encryptedIds = columns.map((column) => this.hydrator.camelToSnakeCase(column));
    return this;
  }

  constructor(table: string, encryptedColumns: string[]) {
    this.tableName = this.hydrator.sqlName(table, 'table');
    this.encryptedColumns = encryptedColumns.map(column => this.hydrator.camelToSnakeCase(column));
  }

  /** The columns the selected values go into, in the order of the SELECT. */
  columns(columns: readonly (WritableKeys<T> & string)[]): this {
    this.targetColumns = [...columns];
    return this;
  }

  /** The query whose rows are inserted. */
  from(query: SelectSource): this {
    this.source = query;
    return this;
  }

  /** Constants set on every inserted row. */
  values(values: Partial<Writable<T>>): this {
    this.constants = { ...this.constants, ...values };
    return this;
  }

  build(): BuiltQuery {
    if (this.targetColumns.length === 0) {
      throw new LakesError("LakesORM: insertUsingQuery() needs at least one column in columns()");
    }
    if (!this.source) {
      throw new LakesError("LakesORM: insertUsingQuery() needs the query to insert from(...)");
    }

    const source = this.source.build();
    const params = [...source.params];

    // constants are encrypted as in any other write; undefined ones are left out
    const constants = Object.entries(this.hydrator.convertKeysToSnakeCase(definedOnly(this.constants)));
    const target = [...this.targetColumns.map(column => this.hydrator.sqlName(column)), ...constants.map(([column]) => column)];

    // the source query keeps its own placeholders ($1..); the constants come after them
    let select = source.sql;
    if (constants.length > 0) {
      const placeholders = constants.map(([, value]) => {
        params.push(value);
        return `$${params.length}`;
      });
      select = `SELECT source.*, ${placeholders.join(', ')} FROM (${source.sql}) AS source`;
    }

    return { sql: `INSERT INTO ${this.tableName} (${target.join(', ')}) ${select} RETURNING *`, params };
  }

  /** Runs the INSERT ... SELECT: the inserted rows. */
  async execute(): Promise<T[]> {
    const rows = await this.connection.rows<Record<string, unknown>>(this.build());

    return this.hydrator.hydrate(rows) as T[];
  }
}
