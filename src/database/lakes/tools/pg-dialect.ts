// pg-dialect.ts: PostgreSQL's SQL
import type { Dialect } from '../interfaces/dialect';

/** The SQL of PostgreSQL (DB_DRIVER=pgsql): the types and expressions of DataType are written as they are. */
export class PgDialect implements Dialect {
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

  olderThan(column: string, minutes: number): string {
    return `${column} < NOW() - INTERVAL '${Math.trunc(minutes)} minutes'`;
  }
}
