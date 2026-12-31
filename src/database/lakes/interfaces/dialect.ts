// dialect.ts: the SQL that differs between databases
import type { RowLock } from './lock';

/**
 * How a database writes the SQL that isn't the same everywhere. The builders and the migration runner
 * write everything else themselves, with $1, $2... placeholders, and ask the dialect of their connection
 * (`connection.dialect`, from its driver) for the rest: PgDialect (dialects/pg-dialect.ts) for PostgreSQL, SqliteDialect
 * (dialects/sqlite-dialect.ts) for SQLite.
 */
export interface Dialect {
  /** The driver it is for (DB_DRIVER). */
  readonly driver: string;

  /**
   * Whether VALUES takes the keyword DEFAULT for a column a row leaves out (PostgreSQL); SQLite does not, so rows
   * that set different columns go in INSERTs of their own.
   */
  readonly defaultInValues: boolean;

  /**
   * The row lock at the end of a SELECT (lockForUpdate(), sharedLock()), with its leading space: ` FOR UPDATE OF users NOWAIT`.
   * Empty where the database has no row locks (SQLite, whose transactions hold the whole database for writing from their BEGIN).
   */
  lockClause(lock: RowLock): string;

  /** The current date and time, in SQL: NOW(). */
  now(): string;

  /** A column type as the database writes it, from a DataType (or sqlType()) of addColumn(). */
  columnType(type: string): string;

  /** A column's DEFAULT expression as the database writes it, from addColumn()'s default or defaultFn. */
  columnDefault(expression: string | number): string;

  /** The column definition of a key numbered by the database: `id SERIAL PRIMARY KEY` without its name. */
  autoIncrementKey(): string;

  /** The statement that drops a table, and what depends on it, when it exists. */
  dropTable(table: string): string;

  /**
   * The statement that changes a table: `adds` are its ADD COLUMN / ADD PRIMARY KEY clauses, `drops`
   * its DROP COLUMN clauses (one at least, in all).
   */
  alterTable(table: string, adds: string[], drops: string[]): string;

  /** A comparison operator (checked by the hydrator) as the database writes it: SQLite has no ILIKE. */
  operator(operator: string): string;

  /** What RETURNING gives for every column of the changed `table` (an UPDATE may join other tables). */
  returningAll(table: string): string;

  /** The condition that a JSON column contains the JSON value of the placeholder `param` (whereJsonContains()). */
  jsonContains(column: string, param: string): string;

  /**
   * The value of a JSON column at a path of keys, as text (whereJsonEquals()): each key is a placeholder
   * of `keys`, so key names are never SQL.
   */
  jsonText(column: string, keys: string[]): string;

  /** The condition that a date column is more than `minutes` minutes old (a null date is not: the caller checks IS NULL). */
  olderThan(column: string, minutes: number): string;

  /**
   * A query of the database's tables (`lakes seed -e`): one row per table and column of a foreign key, columns
   * `table_name`, `column_name`, `references_table` and `references_column` (nulls for a table without one).
   */
  tableReferences(): string;

  /**
   * A query of the columns of the table $1, in order (`lakes seed -e`): `column_name`, `type` (as declared),
   * `generated` ('identity' for GENERATED ALWAYS AS IDENTITY, 'computed' for a GENERATED column, else '') and
   * `primary_key` (true or 1 for a column of the primary key).
   */
  tableColumns(): string;

  /**
   * The statement that moves the id sequence of `table`.`column` past its largest value, after rows were
   * inserted with their ids (PostgreSQL: setval() of the column's sequence, $1 the table and $2 the column);
   * null where nothing is needed (SQLite: an INTEGER PRIMARY KEY continues from the largest).
   */
  syncIds(table: string, column: string): string | null;
}
