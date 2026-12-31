// pg-dialect.ts: PostgreSQL's SQL
import type { Dialect } from '../interfaces/dialect';
import type { RowLock } from '../interfaces/lock';

/** The SQL of PostgreSQL (DB_DRIVER=pgsql): the types and expressions of DataType are written as they are. */
export class PgDialect implements Dialect {
  readonly defaultInValues = true;

  readonly driver = 'pgsql';

  now(): string {
    return 'NOW()';
  }

  columnType(type: string): string {
    return type;
  }

  columnDefault(expression: string | number): string {
    return String(expression);
  }

  autoIncrementKey(): string {
    return 'SERIAL PRIMARY KEY';
  }

  // CASCADE: the foreign keys and views that depend on the table go with it
  dropTable(table: string): string {
    return `DROP TABLE IF EXISTS ${table} CASCADE`;
  }

  // one ALTER TABLE for every clause: ALTER TABLE t ADD COLUMN ..., DROP COLUMN ...;
  alterTable(table: string, adds: string[], drops: string[]): string {
    const addKey = adds.length ? ' ' : '';
    const addComma = drops.length ? (adds.length ? ', \n' : ' ') : '';
    return `ALTER TABLE ${table}${addKey}${adds.join(',\n')}${addComma}${drops.join(',\n')};`.trim();
  }

  operator(operator: string): string {
    return operator;
  }

  // only the changed table's columns, not those of the tables an UPDATE ... FROM joins
  returningAll(table: string): string {
    return `${table}.*`;
  }

  // jsonb containment: settings @> $1::jsonb
  jsonContains(column: string, param: string): string {
    return `${column} @> ${param}::jsonb`;
  }

  // settings -> $1::text ->> $2::text: -> down to the last key, whose value ->> gives as text
  jsonText(column: string, keys: string[]): string {
    return keys.reduce((path, key, index) => `${path} ${index === keys.length - 1 ? '->>' : '->'} ${key}::text`, column);
  }

  // FOR UPDATE / FOR SHARE [OF t, ...] [NOWAIT | SKIP LOCKED]
  lockClause(lock: RowLock): string {
    const of = lock.of.length > 0 ? ` OF ${lock.of.join(', ')}` : '';
    const wait = lock.noWait ? ' NOWAIT' : lock.skipLocked ? ' SKIP LOCKED' : '';
    return ` FOR ${lock.mode === 'update' ? 'UPDATE' : 'SHARE'}${of}${wait}`;
  }

  olderThan(column: string, minutes: number): string {
    return `${column} < NOW() - INTERVAL '${Math.trunc(minutes)} minutes'`;
  }

  // the tables of the public schema, each with the columns of its foreign keys and what they point at
  tableReferences(): string {
    return `SELECT c.relname AS table_name, a.attname AS column_name, r.relname AS references_table, ra.attname AS references_column
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_constraint con ON con.conrelid = c.oid AND con.contype = 'f'
LEFT JOIN pg_class r ON r.oid = con.confrelid
LEFT JOIN LATERAL unnest(con.conkey, con.confkey) AS k(attnum, refnum) ON true
LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
LEFT JOIN pg_attribute ra ON ra.attrelid = con.confrelid AND ra.attnum = k.refnum
WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition
ORDER BY c.relname`;
  }

  // the columns of a table of the public schema: type, generated or identity, part of the primary key
  tableColumns(): string {
    return `SELECT a.attname AS column_name, format_type(a.atttypid, a.atttypmod) AS type,
  CASE WHEN a.attidentity = 'a' THEN 'identity' WHEN a.attgenerated <> '' THEN 'computed' ELSE '' END AS generated,
  EXISTS (SELECT 1 FROM pg_constraint p WHERE p.conrelid = c.oid AND p.contype = 'p' AND a.attnum = ANY (p.conkey)) AS primary_key
FROM pg_attribute a
JOIN pg_class c ON c.oid = a.attrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relname = $1 AND a.attnum > 0 AND NOT a.attisdropped
ORDER BY a.attnum`;
  }

  // a column without a sequence (a uuid id) gives NULL, and setval(NULL, ...) does nothing
  syncIds(table: string, column: string): string {
    return `SELECT setval(pg_get_serial_sequence($1, $2), COALESCE(MAX(${column}), 0) + 1, false) FROM ${table}`;
  }
}
