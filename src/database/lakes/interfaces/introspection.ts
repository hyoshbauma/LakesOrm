import type { TableSchema } from "./structure";

/** A column of an existing table, as PostgreSQL's catalog describes it (`lakes database --import`). */
export interface DbColumn {
  /** The column's SQL name. */
  name: string;
  /** format_type(): 'integer', 'character varying(255)', 'numeric(10,2)', 'mood', 'text[]' */
  type: string;
  /** pg_type.typname: 'int4', 'varchar', 'mood', '_text' */
  typeName: string;
  /** pg_type.typtype: 'b' base, 'e' enum, 'd' domain, ... */
  typeKind: string;
  /** for an array: its element's typname and typtype */
  elementType: string | null;
  elementKind: string | null;
  /** False for a NOT NULL column. */
  nullable: boolean;
  /** pg_get_expr() of the default: 'now()', '''a''::character varying', 'nextval(...)' */
  defaultValue: string | null;
  /** attidentity: '' none, 'a' always, 'd' by default */
  identity: string;
  /** attgenerated: '' none, 's' stored */
  generated: string;
}

/** A constraint of an existing table: primary key, unique, foreign key, check or exclusion. */
export interface DbConstraint {
  name: string;
  /** pg_constraint.contype: 'p' primary key, 'u' unique, 'f' foreign key, 'c' check, 'x' exclusion */
  kind: 'p' | 'u' | 'f' | 'c' | 'x';
  /** The constrained columns, in order. */
  columns: string[];
  /** For a foreign key: the referenced table and its schema; null otherwise */
  foreignTable: string | null;
  foreignSchema: string | null;
  /** For a foreign key: the referenced columns, in order */
  foreignColumns: string[];
  /** confdeltype / confupdtype: 'a' no action, 'r' restrict, 'c' cascade, 'n' set null, 'd' set default */
  onDelete: string | null;
  onUpdate: string | null;
  /** pg_get_constraintdef(): 'FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE' */
  definition: string;
}

/** An index that no constraint owns. */
export interface DbIndex {
  name: string;
  /** The indexed columns (empty for an index on expressions only). */
  columns: string[];
  /** a plain btree index on columns, which addIndex() writes the same */
  plain: boolean;
  /** pg_get_indexdef(): the CREATE INDEX statement */
  definition: string;
}

/** An enum type of the schema. */
export interface DbEnum {
  name: string;
  /** Its values, in their order. */
  labels: string[];
}

/** A table of the schema, with its columns, constraints and other indexes. */
export interface DbTable {
  /** The table's SQL name. */
  name: string;
  /** In the table's column order. */
  columns: DbColumn[];
  constraints: DbConstraint[];
  /** The indexes no constraint owns. */
  indexes: DbIndex[];
}

/** What the catalog says about the schema: its tables and enum types. */
export interface DbSchema {
  /** The tables of the `public` schema. */
  tables: DbTable[];
  /** The enum types of the `public` schema. */
  enums: DbEnum[];
}

/** A table of `lakes database --import`, ready to be written: its names (key, class) and what its migration runs. */
export interface ImportedTable {
  /** Its key, class name and migration time, as table -c would give them. */
  schema: TableSchema;
  /** The table as the catalog described it. */
  table: DbTable;
  /** run before createTable(): CREATE TYPE of the enums this table is the first to use */
  before: string[];
  /** run after createTable(): constraints and indexes createTable() can't write */
  after: string[];
  /** run in down() after dropTable(): DROP TYPE of the enums created in `before` */
  dropTypes: string[];
  /** foreign keys written with addColumn(): column name -> the table key and column */
  foreignKeys: Map<string, { table: string; column: string; onDelete?: string; onUpdate?: string }>;
}

/** What `lakes database --import` will write, and what it leaves out. */
export interface ImportPlan {
  /** The tables to write, in foreign-key order. */
  tables: ImportedTable[];
  /** tables of the database left out, each with the reason */
  skipped: { table: string; reason: string }[];
  /** Things to look at in what was written, such as a foreign key moved to a raw query. */
  warnings: string[];
}

/** What `lakes database --import` was asked for. */
export interface ImportOptions {
  /** only these tables (their SQL names); all the tables of the schema when not given */
  tables?: string[];
}
