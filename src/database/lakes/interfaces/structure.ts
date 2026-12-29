import type { foreignKeyAction, ColumnNames, DataType, Operator } from "../types/type-db";


// Represents a built query ready for execution
export interface BuiltQuery {
  /** The SQL text, with $1, $2... where the values go. */
  sql: string;
  /** The values of $1, $2..., in order. */
  params: unknown[];
}

/** The table and column a foreign key column points at, and what it does when they change. */
export interface foreignKey {
  // checked by addColumn() against the migration's DatabaseSchema
  table:  string;
  /** The referenced column. */
  column:  string;
  /** What happens to this row when the referenced row is deleted. */
  onDelete?: foreignKeyAction, 
  /** What happens to this row when the referenced key changes. */
  onUpdate?: foreignKeyAction;
}

/** A column of CREATE TABLE / ALTER TABLE, as addColumn() records it. */
export interface ColumnType {
  /** The column's name (snake_case in the SQL). */
  name: string;
  /** The column's SQL type. */
  type: DataType;
  /** Whether it accepts NULL. */
  nullable: boolean;
  primaryKey: boolean;
  unique: boolean;
  /** The DEFAULT: a value, or a SQL function such as NOW(). */
  defaultValue?: string | number ;
  /** The foreign key, when the column is one. */
  references?: foreignKey;
  /** A GENERATED ALWAYS AS column: the columns it reads and its formula. */
  isGenerated?: {
    dependsOn : string[],
    expression : string
  }
}

/** An index of CREATE TABLE / ALTER TABLE: its name and its columns. */
export interface IndexDefinition<T> {
  name: string;
  columns: ColumnNames<T>[];
}

// A condition in a WHERE clause
export interface WhereCondition {
  /** The column, as written in the SQL. */
  column: string;
  operator: Operator;
  /** The value; none for IS NULL / IS NOT NULL. */
  value?: unknown;
}

/** src/database/data/database.json: the tables the CLI made. */
export interface DatabaseJson 
{
    /** Always 'lakes'. */
    name : string;
    /** The tables made with `table -c` (or imported). */
    tables: TableSchema[]
    /** How many tables there are. */
    tableCount: number;
    // written empty and never read
    migration : string[];
}

/** A table of database.json. */
export interface TableSchema
{
    /** The table's key: the model file's name (user, orderitem). */
    name: string;
    /** The model's class name, without Table (User). */
    class: string;
    /** The timestamp of its create migration (the file's leading digits). */
    migration: string;
    /** timestamps of the alter migrations made with `table -a` (files <timestamp>_alter_<name>.ts, the name in kebab-case) */
    alterations?: string[];
}

/** The parts of a date, zero-padded, that migration timestamps are made of (ToolLakesService.getDateTime()). */
export interface DateTimeLakes {
    // the year
    yeah: number;
    month: string;
    day: string;
    hours:string;
    minutes: string;
    seconds: string;
}

/** A query whose SELECT feeds insertUsingQuery(): any builder with build(). */
export interface SelectSource {
  /** The SELECT's SQL and its values. */
  build(): BuiltQuery;
}
