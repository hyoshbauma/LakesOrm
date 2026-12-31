// sqlite-dialect.ts: SQLite's SQL
import type { Dialect } from '../interfaces/dialect';
import type { RowLock } from '../interfaces/lock';
import { LakesError } from '../tools/lakes-error';

// the current time as SQLite writes it for LakesORM: ISO 8601 in UTC, as JavaScript dates are sent (sqliteValue()),
// so that dates written by the database and by the application compare as text
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

// PostgreSQL's types that SQLite has nothing for
const POSTGRES_ONLY_TYPES = new Set(['INTERVAL', 'MONEY', 'INET', 'CIDR', 'MACADDR', 'XML', 'TSVECTOR']);

/**
 * The SQL of SQLite (DB_DRIVER=sqlite). SQLite takes PostgreSQL's type names (TIMESTAMP WITH TIME ZONE,
 * VARCHAR(255), JSONB...) and keeps them, which tells LakesORM how to read the values back; only the
 * numbered types become INTEGER, and the types SQLite has nothing for are refused.
 */
export class SqliteDialect implements Dialect {
  // VALUES (?1, DEFAULT) is a syntax error in SQLite
  readonly defaultInValues = false;

  readonly driver = 'sqlite';

  now(): string {
    return NOW;
  }

  // SERIAL: a column INTEGER PRIMARY KEY is numbered by SQLite (it is the row's id)
  columnType(type: string): string {
    const upper = type.trim().toUpperCase();
    if (upper === 'SERIAL' || upper === 'SMALLSERIAL' || upper === 'BIGSERIAL') return 'INTEGER';
    if (upper === 'BYTEA') return 'BLOB';
    if (POSTGRES_ONLY_TYPES.has(upper)) {
      throw new LakesError(`LakesORM: SQLite has no ${upper} type: use TEXT (or another type of DataType), or sqlType() for a type SQLite knows`);
    }
    return type;
  }

  // an expression goes between parentheses in a DEFAULT; values (numbers, 'text') as they are
  columnDefault(expression: string | number): string {
    const text = String(expression).trim();
    if (text.toUpperCase() === 'NOW()') return `(${NOW})`;
    if (/^(gen_random_uuid|uuidv7)\(\)$/i.test(text)) {
      throw new LakesError(
        `LakesORM: SQLite can't make ids with ${text}: give them from the application (uuidv7() of lakesorm), `
        + `or number them with SERIAL`
      );
    }
    return text;
  }

  autoIncrementKey(): string {
    return 'INTEGER PRIMARY KEY AUTOINCREMENT';
  }

  // no CASCADE: SQLite drops the table alone (foreign keys pointing to it fail on their next write)
  dropTable(table: string): string {
    return `DROP TABLE IF EXISTS ${table}`;
  }

  // one ALTER TABLE per clause: SQLite takes a single ADD COLUMN or DROP COLUMN each time
  alterTable(table: string, adds: string[], drops: string[]): string {
    const key = adds.find((clause) => /^ADD PRIMARY KEY/i.test(clause));
    if (key) {
      throw new LakesError(`LakesORM: SQLite can't add a primary key to the table ${table}: give it in createTable() (addPrimaryKeys()), or make a new table`);
    }
    for (const clause of adds) SqliteDialect.checkAddColumn(table, clause);
    return [...adds, ...drops].map((clause) => `ALTER TABLE ${table} ${clause};`).join('\n');
  }

  // what SQLite refuses in ADD COLUMN, as a LakesError that says what to do instead: a primary key, UNIQUE,
  // a default that is an expression (NOW()), NOT NULL without a default. The clause is the builder's:
  // ADD COLUMN "name" TYPE [PRIMARY KEY] [NOT NULL] [UNIQUE] [DEFAULT value] [REFERENCES ...] [GENERATED ...]
  private static checkAddColumn(table: string, clause: string): void {
    const match = /^ADD COLUMN "([^"]*)"(.*)$/is.exec(clause.trim());
    if (!match) return;
    const [, column, rest] = match as unknown as [string, string, string];
    const tail = rest.search(/\s(DEFAULT|REFERENCES|GENERATED)\s/i);
    const head = tail < 0 ? rest : rest.slice(0, tail);
    const defaultValue = tail < 0 ? undefined : /^\s*DEFAULT\s+(.*?)(\s+(REFERENCES|GENERATED)\s.*)?$/is.exec(rest.slice(tail))?.[1];
    const where = `the column ${column} to the table ${table}`;

    if (/\bPRIMARY KEY\b/i.test(head)) {
      throw new LakesError(`LakesORM: SQLite can't add ${where} as a primary key: give it in createTable(), or make a new table`);
    }
    if (/\bUNIQUE\b/i.test(head)) {
      throw new LakesError(
        `LakesORM: SQLite can't add ${where} as UNIQUE: add it without unique, then a unique index `
        + `(DB.rawQuery('CREATE UNIQUE INDEX ...'))`
      );
    }
    if (defaultValue?.trim().startsWith('(')) {
      throw new LakesError(
        `LakesORM: SQLite can't add ${where} with a default that is an expression (NOW() or another function): `
        + `give a constant default or none, then fill the column with update()`
      );
    }
    if (/\bNOT NULL\b/i.test(head) && defaultValue === undefined) {
      throw new LakesError(`LakesORM: SQLite can't add ${where} as NOT NULL without a default: give it a default value, or make it nullable`);
    }
  }

  operator(operator: string): string {
    // LIKE: SQLite's LIKE ignores case (for ASCII letters)
    if (operator === 'ILIKE') return 'LIKE';
    if (operator === '@>') throw new LakesError(SqliteDialect.NO_CONTAINS);
    return operator;
  }

  // RETURNING gives the columns of the changed table: SQLite takes no table.*
  returningAll(_table: string): string {
    return '*';
  }

  jsonContains(_column: string, _param: string): string {
    throw new LakesError(SqliteDialect.NO_CONTAINS);
  }

  // settings -> ?1 ->> ?2 as text, as PostgreSQL's ->> gives it (so 2 and '2' both match a 2)
  jsonText(column: string, keys: string[]): string {
    const path = keys.reduce((json, key, index) => `${json} ${index === keys.length - 1 ? '->>' : '->'} ${key}`, column);
    return `CAST(${path} AS TEXT)`;
  }

  // no row locks: a transaction holds the whole database for writing from its BEGIN IMMEDIATE, which is more than
  // FOR UPDATE / FOR SHARE; no other writer can hold a row, so SKIP LOCKED leaves none out and NOWAIT never waits
  lockClause(_lock: RowLock): string {
    return '';
  }

  olderThan(column: string, minutes: number): string {
    return `${column} < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${Math.trunc(minutes)} minutes')`;
  }

  // the tables of the file (not SQLite's own), each with the columns of its foreign keys and what they point at
  // (a foreign key without a column points at the primary key)
  tableReferences(): string {
    return `SELECT m.name AS table_name, f."from" AS column_name, f."table" AS references_table,
  COALESCE(f."to", (SELECT p.name FROM pragma_table_info(f."table") p WHERE p.pk = 1)) AS references_column
FROM sqlite_master m
LEFT JOIN pragma_foreign_key_list(m.name) f
WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%'
ORDER BY m.name`;
  }

  // the columns of a table: declared type, generated (hidden 2 and 3), part of the primary key
  tableColumns(): string {
    return `SELECT name AS column_name, type, CASE WHEN hidden IN (2, 3) THEN 'computed' ELSE '' END AS generated, pk > 0 AS primary_key
FROM pragma_table_xinfo($1)
WHERE hidden <> 1
ORDER BY cid`;
  }

  // an INTEGER PRIMARY KEY (the rowid) continues from the largest id: nothing to move
  syncIds(): null {
    return null;
  }

  /** The error of a JSON containment (@>), which SQLite does not have. */
  static readonly NO_CONTAINS = "LakesORM: SQLite has no JSON containment (@>, whereJsonContains()): compare one value with whereJsonEquals(column, path, value)";
}
