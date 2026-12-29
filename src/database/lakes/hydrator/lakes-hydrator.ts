import { naming as defaultNaming, type LakesNamingStrategy } from './lakes-naming';
import { RowMapper } from './row-mapper';
import { LakesCrypto } from '../tools/lakes-crypto';
import { LakesError } from '../tools/lakes-error';
import { randomUUID } from 'crypto';
import type { TableSettings } from '../interfaces/encryption';

// the settings types, for the builders that import them from here
export type { EncryptedColumns, TableSettings } from '../interfaces/encryption';

// a hydrator made without a table: nothing encrypted, nothing hidden
const NO_SETTINGS: TableSettings = { values: [], ids: [] };

/**
 * Everything a query does with one table's names and values, before it is sent and after it comes back:
 * - rows: database rows to application rows (hydrate()) and back (convertKeysToSnakeCase()), with a
 *   LakesNamingStrategy (snake_case column names ↔ camelCase keys) and a RowMapper (one row at a time);
 * - encryption, with LakesCrypto and the APP_KEY of the environment: cipher(), dbEncryption() /
 *   decryptValue() for encrypted columns, encryptId() / decryptId() for encrypted ids;
 * - the parts of a query that can't be parameters (names, operators, ORDER BY, LIMIT), checked before
 *   they go into the SQL: sqlName(), sqlOperator(), sqlDirection(), sqlCount(), whereCondition(), whereInParams();
 * - the rules of encrypted ids: idParam(), newId(), withIds().
 * It reads the table's settings (its encrypted columns and ids, its name) on every use, from the
 * builder or model that made it.
 */
export class LakesHydrator {
  /**
   * @param table The table's settings, read on every use: a builder or model sets them after it was made.
   */
  constructor(
    private readonly table: () => TableSettings = () => NO_SETTINGS,
    readonly naming: LakesNamingStrategy = defaultNaming,
  ) {}

  /** The row mapper of the table's current encrypted columns. */
  get rows(): RowMapper {
    return new RowMapper(this.table(), this.naming);
  }

  /** A row (or a list, or a JSON value) read from the database: camelCase keys, encrypted columns decrypted. */
  hydrate<T>(value: T, nested: boolean = false): T {
    return this.rows.fromDatabase(value, nested);
  }

  /** Each row of a list, as hydrate() returns it. */
  hydrateAll<T>(rows: T[]): T[] {
    return this.rows.fromDatabaseList(rows);
  }

  // ---- names and rows to write ----

  /** The column name (snake_case) of a key. */
  camelToSnakeCase(key: string): string {
    return this.naming.toSnake(key);
  }

  /** A row to write: snake_case keys, encrypted columns and ids encrypted. */
  convertKeysToSnakeCase(row: Record<string, unknown>): Record<string, unknown> {
    const converted = this.rows.toDatabase(row);

    // the keys of a row become column names in the SQL: a row built from a request must not bring its own SQL
    for (const column of Object.keys(converted)) this.sqlName(column);

    return converted;
  }

  // ---- encryption: LakesCrypto, with the APP_KEY of the environment ----

  /** The cipher of APP_KEY (a ConfigurationError when APP_KEY is not set). */
  cipher(): LakesCrypto {
    return LakesCrypto.fromEnv();
  }

  /** The value of an encrypted column, encrypted (random IV). */
  dbEncryption(value: string): string {
    return LakesCrypto.encryptColumn(value);
  }

  /** The value of an encrypted column, decrypted. */
  decryptValue(value: unknown): unknown {
    return LakesCrypto.decryptColumn(value);
  }

  /** An id, encrypted the same way every time (lookups, joins and foreign keys depend on it). */
  encryptId(value: unknown): unknown {
    return LakesCrypto.encryptId(value);
  }

  /** An encrypted id, decrypted. */
  decryptId(value: unknown): unknown {
    return LakesCrypto.decryptId(value);
  }

  // ---- the parts of a query that can't be parameters (names, operators, ORDER BY, LIMIT): checked before they go into the SQL ----

  // a name, or table.name, or * / table.*
  private static readonly IDENTIFIER = /^(?:[A-Za-z_][A-Za-z0-9_]*\.)?(?:[A-Za-z_][A-Za-z0-9_]*|\*)$/;

  // the operators where() and joins accept
  private static readonly OPERATORS = new Set(['=', '!=', '<>', '>', '<', '>=', '<=', 'LIKE', 'ILIKE', '@>', 'IS NULL', 'IS NOT NULL']);

  // operators where() used to accept that never made valid SQL there
  private static readonly OPERATOR_HINTS: Record<string, string> = {
    'IN': 'use whereIn(column, values)',
    'NOT IN': 'where() cannot take a list: use whereIn() on the values to keep, or DB.rawQuery()',
    '->': 'use whereJsonEquals(column, path, value)',
    '->>': 'use whereJsonEquals(column, path, value)',
  };

  /** A table or column name as it goes into the SQL: snake_case, only letters, digits and _ (users.id and * allowed). */
  sqlName(name: string, what: 'column' | 'table' = 'column'): string {
    const snake = this.camelToSnakeCase(String(name));

    if (!LakesHydrator.IDENTIFIER.test(snake)) {
      throw new LakesError(`LakesORM: '${name}' is not a valid ${what} name: use letters, digits and _ only (a column may name its table: users.id)`);
    }

    return snake;
  }

  /** A comparison operator of where() or a join. */
  sqlOperator(operator: string): string {
    const upper = String(operator).trim().toUpperCase();
    if (LakesHydrator.OPERATORS.has(upper)) return upper;

    const hint = LakesHydrator.OPERATOR_HINTS[upper];
    throw new LakesError(hint
      ? `LakesORM: where() does not take '${operator}': ${hint}`
      : `LakesORM: '${operator}' is not a supported operator (=, !=, <>, >, <, >=, <=, LIKE, ILIKE, @>)`);
  }

  /** ASC or DESC (asc / desc accepted). */
  sqlDirection(direction: string): 'ASC' | 'DESC' {
    const upper = String(direction).toUpperCase();
    if (upper === 'ASC' || upper === 'DESC') return upper;

    throw new LakesError(`LakesORM: orderBy() takes 'ASC' or 'DESC', not '${direction}'`);
  }

  /** A LIMIT or OFFSET: a whole number, 0 or more. */
  sqlCount(count: number, what: 'limit' | 'offset'): number {
    if (!Number.isInteger(count) || count < 0) {
      throw new LakesError(`LakesORM: ${what}() takes a whole number of 0 or more, not ${String(count)}`);
    }

    return count;
  }

  /**
   * One where() condition as it is sent. null with = or != means IS NULL / IS NOT NULL (= NULL matches no row);
   * undefined is refused, as a value missing by mistake (it would leave its placeholder without a value).
   */
  whereCondition(column: string, operator: string, value: unknown): { column: string; operator: string; param?: unknown; hasParam: boolean } {
    const name = this.sqlName(column);
    const op = this.sqlOperator(operator);

    if (op === 'IS NULL' || op === 'IS NOT NULL') return { column: name, operator: op, hasParam: false };

    if (value === undefined) {
      throw new LakesError(`LakesORM: where('${column}') was given undefined: give it a value, or use whereNull('${column}')`);
    }

    if (value === null) {
      if (op === '=') return { column: name, operator: 'IS NULL', hasParam: false };
      if (op === '!=' || op === '<>') return { column: name, operator: 'IS NOT NULL', hasParam: false };
      throw new LakesError(`LakesORM: where('${column}', '${op}', null) can't match any row: use whereNull() or whereNotNull()`);
    }

    return { column: name, operator: op, param: this.idParam(column, value, op), hasParam: true };
  }

  /** The values of whereIn(), as they are sent. */
  whereInParams(column: string, values: unknown[]): unknown[] {
    this.sqlName(column);

    if (values.some((value) => value === undefined)) {
      throw new LakesError(`LakesORM: whereIn('${column}') was given undefined in its list`);
    }

    return values.map((value) => this.idParam(column, value));
  }

  // ---- ids ----

  /** A value compared with `column`: encrypted the same way when the column is an encrypted id. */
  idParam(column: string, value: unknown, operator: string = '='): unknown {
    const { values, ids } = this.table();
    const own = this.camelToSnakeCase(this.ownColumn(column));

    // a value encrypted with a random IV never equals its plaintext, nor another encryption of it
    if (values.includes(own)) {
      throw new LakesError(`LakesORM: '${column}' is an encrypted column (random IV): a query can't search or compare it; search on another column`);
    }

    if (!ids.includes(own)) return value;

    if (operator !== '=' && operator !== '!=') {
      throw new LakesError(`LakesORM: '${operator}' cannot be used on '${column}', an encrypted id only supports =, != and whereIn`);
    }

    return this.encryptId(value);
  }

  // a column can be written with this table's name in front, as a join needs (users.id)
  private ownColumn(column: string): string {
    const tableName = this.table().table;

    return tableName && column.startsWith(`${tableName}.`) ? column.slice(tableName.length + 1) : column;
  }

  /** A new id for a row of a table with an encrypted id. */
  newId(): string {
    return randomUUID();
  }

  /** The rows, each with an id when the table's id is encrypted (the database cannot generate one). */
  withIds<R>(rows: R[]): R[] {
    if (!this.table().ids.includes('id')) return rows;

    return rows.map((row) => (row as { id?: unknown }).id == null ? { ...row, id: this.newId() } : row);
  }
}
