import type { foreignKeyAction, ColumnNames, DataType, Operator } from "../types/type-db";


// Represents a built query ready for execution
export interface BuiltQuery {
  sql: string;
  params: unknown[];
}

export interface foreignKey {
  // checked by addColumn() against the migration's DatabaseSchema
  table:  string;
  column:  string;
  onDelete?: foreignKeyAction, 
  onUpdate?: foreignKeyAction;
}

export interface ColumnType {
  name: string;
  type: DataType;
  nullable: boolean;
  primaryKey: boolean;
  unique: boolean;
  defaultValue?: string | number ;
  references?: foreignKey;
  isGenerated?: {
    dependsOn : string[],
    expression : string
  }
}

export interface IndexDefinition<T> {
  name: string;
  columns: ColumnNames<T>[];
}

// A condition in a WHERE clause
export interface WhereCondition {
  column: string;
  operator: Operator;
  value?: unknown;
}

//
export interface DatabaseJson 
{
    name : string;
    tables: TableSchema[]
    tableCount: number;
    migration : string[];
}

export interface TableSchema
{
    name: string;
    class: string;
    migration: string;
    /** timestamps of the alter migrations made with `table -a` (files <timestamp>_alter_<name>.ts) */
    alterations?: string[];
}

export interface DateTimeLakes {
    yeah: number;
    month: string;
    day: string;
    hours:string;
    minutes: string;
    seconds: string;
}

/** A query whose SELECT feeds insertUsingQuery(): any builder with build(). */
export interface SelectSource {
  build(): BuiltQuery;
}
