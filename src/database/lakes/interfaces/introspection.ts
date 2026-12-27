import type { TableSchema } from "./structure";

/** A column of an existing table, as PostgreSQL's catalog describes it (`lakes database --import`). */
export interface DbColumn {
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
  kind: 'p' | 'u' | 'f' | 'c' | 'x';
  columns: string[];
  foreignTable: string | null;
  foreignSchema: string | null;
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
  columns: string[];
  /** a plain btree index on columns, which addIndex() writes the same */
  plain: boolean;
  /** pg_get_indexdef(): the CREATE INDEX statement */
  definition: string;
}

export interface DbEnum {
  name: string;
  labels: string[];
}

export interface DbTable {
  name: string;
  columns: DbColumn[];
  constraints: DbConstraint[];
  indexes: DbIndex[];
}

/** What the catalog says about the schema: its tables and enum types. */
export interface DbSchema {
  tables: DbTable[];
  enums: DbEnum[];
}

/** A table of `lakes database --import`, ready to be written: its names in database.json and what its migration runs. */
export interface ImportedTable {
  schema: TableSchema;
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

export interface ImportPlan {
  tables: ImportedTable[];
  /** tables of the database left out, each with the reason */
  skipped: { table: string; reason: string }[];
  warnings: string[];
}

export interface ImportOptions {
  /** only these tables (their SQL names); all the tables of the schema when not given */
  tables?: string[];
}
