import type { foreignKeyAction, ColumnNames, DataType, Operator } from "../types/type-db";
import type { DatabaseSchema } from "./schema";


// Represents a built query ready for execution
export interface BuiltQuery {
  sql: string;
  params: unknown[];
}

export interface foreignKey {
  table:  (keyof DatabaseSchema);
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
