import { Injectable } from "../../../../container";
import type { DbColumn, DbConstraint, DbEnum, DbIndex, DbSchema, DbTable } from "../interfaces/introspection";
import { LakesPool } from "../pools/lakes-pool";

// the schema that is read: the one the models' unqualified table names resolve to
const SCHEMA = 'public';

// the ordinary and partitioned tables (partitions left out), by name
const TABLES_SQL = `
SELECT c.relname::text AS name
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') AND NOT c.relispartition
ORDER BY c.relname`;

// every column, in table order: its full type, the type's name and kind (enum, array element...), nullability,
// default, identity and generated flags
const COLUMNS_SQL = `
SELECT c.relname::text AS table_name, a.attname::text AS name,
  format_type(a.atttypid, a.atttypmod) AS type,
  t.typname::text AS type_name, t.typtype::text AS type_kind,
  et.typname::text AS element_type, et.typtype::text AS element_kind,
  NOT a.attnotnull AS nullable,
  pg_get_expr(d.adbin, d.adrelid) AS default_value,
  a.attidentity::text AS identity, a.attgenerated::text AS generated
FROM pg_attribute a
JOIN pg_class c ON c.oid = a.attrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_type t ON t.oid = a.atttypid
LEFT JOIN pg_type et ON et.oid = t.typelem AND t.typcategory = 'A'
LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
ORDER BY c.relname, a.attnum`;

// primary keys, uniques, foreign keys, checks and exclusions, with their columns in order and the target of a foreign key
const CONSTRAINTS_SQL = `
SELECT c.relname::text AS table_name, con.conname::text AS name, con.contype::text AS kind,
  ARRAY(SELECT a.attname::text FROM unnest(con.conkey) WITH ORDINALITY k(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum ORDER BY k.ord) AS columns,
  rc.relname::text AS foreign_table, rn.nspname::text AS foreign_schema,
  ARRAY(SELECT a.attname::text FROM unnest(con.confkey) WITH ORDINALITY k(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum ORDER BY k.ord) AS foreign_columns,
  NULLIF(con.confdeltype::text, ' ') AS on_delete, NULLIF(con.confupdtype::text, ' ') AS on_update,
  pg_get_constraintdef(con.oid) AS definition
FROM pg_constraint con
JOIN pg_class c ON c.oid = con.conrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_class rc ON rc.oid = con.confrelid
LEFT JOIN pg_namespace rn ON rn.oid = rc.relnamespace
WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') AND con.contype IN ('p', 'u', 'f', 'c', 'x')
ORDER BY c.relname, con.conname`;

// indexes no primary key, unique or exclusion constraint owns; plain: the statement addIndex() would make
const INDEXES_SQL = `
SELECT c.relname::text AS table_name, i.relname::text AS name,
  ARRAY(SELECT a.attname::text FROM unnest(ix.indkey::int2[]) WITH ORDINALITY k(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = ix.indrelid AND a.attnum = k.attnum ORDER BY k.ord) AS columns,
  pg_get_indexdef(ix.indexrelid) AS definition,
  (NOT ix.indisunique AND ix.indexprs IS NULL AND ix.indpred IS NULL
   AND pg_get_indexdef(ix.indexrelid) = format('CREATE INDEX %I ON %I.%I USING btree (%s)', i.relname, n.nspname, c.relname,
     (SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY k.ord) FROM unnest(ix.indkey::int2[]) WITH ORDINALITY k(attnum, ord)
      JOIN pg_attribute a ON a.attrelid = ix.indrelid AND a.attnum = k.attnum))) AS plain
FROM pg_index ix
JOIN pg_class i ON i.oid = ix.indexrelid
JOIN pg_class c ON c.oid = ix.indrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = $1 AND c.relkind IN ('r', 'p')
  AND NOT EXISTS (SELECT 1 FROM pg_constraint con
                  WHERE con.conindid = ix.indexrelid AND con.conrelid = ix.indrelid AND con.contype IN ('p', 'u', 'x'))
ORDER BY c.relname, i.relname`;

// the enum types and their labels, in order
const ENUMS_SQL = `
SELECT t.typname::text AS name,
  ARRAY(SELECT e.enumlabel::text FROM pg_enum e WHERE e.enumtypid = t.oid ORDER BY e.enumsortorder) AS labels
FROM pg_type t
JOIN pg_namespace n ON n.oid = t.typnamespace
WHERE n.nspname = $1 AND t.typtype = 'e'
ORDER BY t.typname`;

// a catalog row, snake_case as PostgreSQL sends it
type Row = Record<string, any>;

/**
 * Reads the tables of an existing database from PostgreSQL's catalog (`lakes database --import`):
 * columns, constraints, indexes and enum types of the `public` schema, on the write database.
 */
@Injectable()
export class LakesIntrospector {
  // not a constructor parameter, so the container does not inject one
  readonly connection = new LakesPool();

  /** Reads every table of the schema (columns, constraints, indexes) and every enum type, camelCased into a DbSchema. */
  async readSchema(): Promise<DbSchema> {
    const query = (sql: string) => this.connection.rows<Row>({ sql, params: [SCHEMA] });

    const tableRows = await query(TABLES_SQL);
    const columnRows = await query(COLUMNS_SQL);
    const constraintRows = await query(CONSTRAINTS_SQL);
    const indexRows = await query(INDEXES_SQL);
    const enumRows = await query(ENUMS_SQL);

    // the rows of one table, then each table put together from them
    const of = (rows: Row[], table: string) => rows.filter((row) => row.table_name === table);

    const tables: DbTable[] = tableRows.map((row) => ({
      name: row.name,
      columns: of(columnRows, row.name).map((c): DbColumn => ({
        name: c.name,
        type: c.type,
        typeName: c.type_name,
        typeKind: c.type_kind,
        elementType: c.element_type ?? null,
        elementKind: c.element_kind ?? null,
        nullable: Boolean(c.nullable),
        defaultValue: c.default_value ?? null,
        identity: (c.identity ?? '').trim(),
        generated: (c.generated ?? '').trim(),
      })),
      constraints: of(constraintRows, row.name).map((c): DbConstraint => ({
        name: c.name,
        kind: c.kind,
        columns: c.columns ?? [],
        foreignTable: c.foreign_table ?? null,
        foreignSchema: c.foreign_schema ?? null,
        foreignColumns: c.foreign_columns ?? [],
        onDelete: c.on_delete ?? null,
        onUpdate: c.on_update ?? null,
        definition: c.definition,
      })),
      indexes: of(indexRows, row.name).map((i): DbIndex => ({
        name: i.name,
        columns: i.columns ?? [],
        plain: Boolean(i.plain),
        definition: i.definition,
      })),
    }));

    const enums: DbEnum[] = enumRows.map((row) => ({ name: row.name, labels: row.labels ?? [] }));

    return { tables, enums };
  }
}
