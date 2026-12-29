// dialect.ts: the SQL that differs between databases

/**
 * How a database writes the SQL that isn't the same everywhere. The builders and the migration runner
 * write everything else themselves, with $1, $2... placeholders, and ask the dialect of their connection
 * (`connection.dialect`, from its driver) for the rest: PgDialect (dialects/pg-dialect.ts) for PostgreSQL, SqliteDialect
 * (dialects/sqlite-dialect.ts) for SQLite.
 */
export interface Dialect {
  /** The driver it is for (DB_DRIVER). */
  readonly driver: string;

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
}
