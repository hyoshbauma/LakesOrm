import type { ColumnRef } from "../abstracts/builder-core";
import type { DatabaseSchema } from "../interfaces/schema";


// The row type of a table of the project's DatabaseSchema: Table<'user'>
export type Table<K extends keyof DatabaseSchema> = DatabaseSchema[K];

/**
 * The schema of createTable() / alterTable() when none is given: any table name is accepted in
 * foreignKey.table. Generated migrations give the project's own (`createTable<DatabaseSchema>()`).
 */
export type AnySchema = Record<string, object>;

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

// A when X and Y are exactly the same type, else B: tells a readonly key from a writable one
type IfEquals<X, Y, A, B = never> = (<G>() => G extends X ? 1 : 2) extends (<G>() => G extends Y ? 1 : 2) ? A : B;

/** The columns of T that are not readonly. */
export type WritableKeys<T> = {
  [K in keyof T]-?: IfEquals<{ [Q in K]: T[K] }, { -readonly [Q in K]: T[K] }, K>
}[keyof T];

/** A column select() takes: a column of T ('email', 'users.email'), or one with an alias ('users.email as contact'). */
export type SelectColumn<T> = QualifiedColumn<T> | `${QualifiedColumn<T>} ${'as' | 'AS'} ${string}`;

/** The column an entry of select() reads: 'users.email as contact' -> 'users.email'. */
export type AliasSource<K extends string> = K extends `${infer C} ${'as' | 'AS'} ${string}` ? C : K;

/** The alias of an entry of select(): 'users.email as contact' -> 'contact'; never without one. */
export type AliasName<K extends string> = K extends `${string} ${'as' | 'AS'} ${infer A}` ? A : never;

/**
 * The types of the columns K of T, in order: what a query that selected them returns per row.
 * An optional column counts without undefined (`readonly id?: number` is a number in a row).
 * An aliased column has the type of the column it reads.
 */
export type SelectedTypes<T, K extends readonly string[]> = {
  -readonly [I in keyof K]: Exclude<QualifiedType<T, AliasSource<K[I] & string>>, undefined>
};

/** Carried by a query once select() is called: the types of its selected columns, in order. */
export type Selected<V extends readonly unknown[]> = { readonly __selected?: V };

/** The aliases of select(), each with the type of the column it reads: { contact: string }. */
export type SelectAliases<T, K extends readonly string[]> = {
  [P in K[number] as AliasName<P>]: Exclude<QualifiedType<T, AliasSource<P>>, undefined>
};

/** Carried by a query once it has aliases: the extra keys of its rows. */
export type Aliased<A extends object> = { readonly __aliases?: A };

/** The row type of a query Q on T: T, with the keys of its aliases. */
export type AliasedRow<T, Q> = Q extends { readonly __aliases?: infer A }
  ? unknown extends A ? T : T & NonNullable<A>
  : T;

/** T without its readonly columns (the id, usually): what update() may change. */
export type Writable<T> = Pick<T, WritableKeys<T>>;

/** T with every column nullable: the joined side of a LEFT or RIGHT JOIN. */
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

/** The SQL functions a column default can call. */
export type defaultFn = 'uuidv7()' | 'gen_random_uuid()'| 'NOW()' | 'CURRENT_DATE' ;

// Comparison operators for WHERE clauses
export type ValueOperator = '=' | '!=' | '>' | '<' | '>=' | '<=' | 'LIKE'| 'IN' | 'NOT IN' | '->>' | '@>' | '->';
/** The operators that take no value. */
export type NullOperator = 'IS NULL' | 'IS NOT NULL';
/** Every operator a WHERE condition takes. */
export type Operator = ValueOperator | NullOperator;
/** A value a JSON column holds, or that a JSON condition compares with. */
export type JSONValue = string | number | boolean | null | object;
/** A column type addColumn() takes; sqlType('mood') gives any other (an enum, an array...). */
export type DataType = 'UUID'| 'SERIAL' | 'INT' | 'VARCHAR(255)'| `VARCHAR(${number})` | 'TEXT' | 'DATE' | 'BOOLEAN' | 'TIMESTAMP'| 'TIMESTAMP WITH TIME ZONE' | 'JSON' | 'JSONB'
  | 'SMALLINT' | 'BIGINT' | 'SMALLSERIAL' | 'BIGSERIAL' | 'REAL' | 'DOUBLE PRECISION'
  | 'NUMERIC' | `NUMERIC(${number})` | `NUMERIC(${number}, ${number})`
  | 'VARCHAR' | 'CHAR' | `CHAR(${number})`
  | 'TIME' | 'TIME WITH TIME ZONE' | 'INTERVAL' | 'BYTEA' | 'MONEY' | 'INET' | 'CIDR' | 'MACADDR' | 'XML' | 'TSVECTOR';
/** What a foreign key does ON DELETE / ON UPDATE. */
export type foreignKeyAction = 'NO ACTION' | 'RESTRICT' | 'CASCADE' | 'SET NULL' | 'SET DEFAULT';


// Relationship
export type RelationshipType = 'one' | 'many' | 'manyToMany';


/**
 * What update() may write: a writable column of the updated table O, set to a value
 * of its type or to a column of the query J with that type, `column('users.credit')`.
 */
export type UpdateValues<O, J> = {
  [K in WritableKeys<O>]?: O[K] | ColumnRef<CompatibleColumnNames<J, O[K]> | `${string}.${CompatibleColumnNames<J, O[K]>}`>
};

