import type { DatabaseSchema } from "../interfaces/schema";


// Create the generic helper type
export type Table<K extends keyof DatabaseSchema> = DatabaseSchema[K];

export type RelationTable<K> = Exclude<keyof DatabaseSchema, keyof DatabaseSchema>;

// Helper type to extract column names from a table
// keyof User returns 'id' | 'email' | 'name' | 'created_at' | 'is_active'
export type ColumnNames<T> = keyof T & string;

// Helper type to get the value type of a specific column
export type ColumnType<T, K extends keyof T> = T[K];

// A column of T, bare or with its table in front, as a join needs: 'id' or 'orders.id'.
// Only the column is checked: the table part can be any name.
export type QualifiedColumn<T> = ColumnNames<T> | `${string}.${ColumnNames<T>}`;

// The column a possibly table-prefixed name points at: 'orders.id' -> 'id'
export type Unqualified<K extends string> = K extends `${string}.${infer C}` ? Unqualified<C> : K;

// The value type of a possibly table-prefixed column: 'orders.id' has the type of 'id'
export type QualifiedType<T, K extends string> = T[Unqualified<K> & keyof T];

// Types to track joined tables and compatible join columns
// This allows selecting columns from joined tables
export type JoinedTables<T, U> = T & U;

export type Nullable<T> = { [K in keyof T]: T[K] | null };

// the columns of T whose type matches V, optional or not: a join never matches on null,
// so `readonly id?: number` joins with `userId: number`
export type CompatibleColumnNames<T, V> = {
  [K in ColumnNames<T>]-?: [NonNullable<T[K]>] extends [NonNullable<V>]
    ? [NonNullable<V>] extends [NonNullable<T[K]>]
      ? K
      : never
    : never;
}[ColumnNames<T>];

export type defaultFn = 'uuidv7()' | 'gen_random_uuid()'| 'NOW()' | 'CURRENT_DATE' ;

// Comparison operators for WHERE clauses
export type ValueOperator = '=' | '!=' | '>' | '<' | '>=' | '<=' | 'LIKE'| 'IN' | 'NOT IN' | '->>' | '@>' | '->';
export type NullOperator = 'IS NULL' | 'IS NOT NULL';
export type Operator = ValueOperator | NullOperator;
export type JSONValue = string | number | boolean | null | object;
export type DataType = 'UUID'| 'SERIAL' | 'INT' | 'VARCHAR(255)' | 'TEXT' | 'DATE' | 'BOOLEAN' | 'TIMESTAMP'| 'TIMESTAMP WITH TIME ZONE' | 'JSON' | 'JSONB';
export type foreignKeyAction = 'NO ACTION' | 'RESTRICT' | 'CASCADE' | 'SET NULL' | 'SET DEFAULT';


// Relationship
export type RelationshipType = 'one' | 'many' | 'manyToMany';



