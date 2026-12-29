// row-mapper.ts
import { LakesCrypto } from '../tools/lakes-crypto';
import { naming, type LakesNamingStrategy } from './lakes-naming';
import type { TableSettings } from '../interfaces/encryption';

/**
 * Turns a row of the application (camelCase, plain values) into a row of the database
 * (snake_case, encrypted columns encrypted with LakesCrypto and APP_KEY), and back; rows read back
 * leave out the table's hidden columns.
 */
export class RowMapper {
  /**
   * @param encrypted The table's encrypted columns and ids and its hidden columns (snake_case).
   * @param names How keys turn into column names and back.
   */
  constructor(
    private readonly encrypted: TableSettings,
    private readonly names: LakesNamingStrategy = naming,
  ) {}

  /** A row to write: snake_case keys, encrypted columns and ids encrypted. */
  toDatabase(row: Record<string, unknown>): Record<string, unknown> {
    const result: Record<string, unknown> = {};

    for (const key of Object.keys(row)) {
      const column = this.names.toSnake(key);

      if (this.encrypted.ids.includes(column)) {
        result[column] = LakesCrypto.encryptId(row[key]);
      } else if (this.encrypted.values.includes(column)) {
        result[column] = LakesCrypto.encryptColumn(row[key] as string);
      } else {
        result[column] = row[key];
      }
    }

    return result;
  }

  /**
   * A row (or a list of rows) read from the database: camelCase keys, also inside JSON values,
   * and encrypted columns decrypted. The result has the shape of T with camelCased keys.
   */
  fromDatabase<T>(value: T, nested: boolean = false): T {
    // only plain objects are rows or JSON values: a Date, a Buffer (bytea) and the like stay as they are
    if (value instanceof Date || ArrayBuffer.isView(value)) return value;

    if (Array.isArray(value)) {
      return value.map((item) => this.fromDatabase(item, nested)) as T;
    }

    if (value === null || typeof value !== 'object') return value;

    // hidden columns are columns of the row: they never come out; a key with the same name inside a JSON value is not one
    const hidden = nested ? [] : this.encrypted.hidden ?? [];

    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !hidden.includes(key))
        .map(([key, column]) => [this.names.toCamel(key), this.readColumn(key, column, nested)]),
    ) as T;
  }

  /** Each row of a list, as fromDatabase() returns it. */
  fromDatabaseList<T>(rows: T[]): T[] {
    return rows.map((row) => this.fromDatabase(row));
  }

  // the value of one key of a row read back: decrypted when it is an encrypted column, camelCased inside when it is JSON
  private readColumn(key: string, value: unknown, nested: boolean): unknown {
    // encrypted ids are columns of the row itself, not keys inside a JSON value
    if (!nested && this.encrypted.ids.includes(key)) return LakesCrypto.decryptId(value);

    // encrypted columns are columns of the row too: a key with the same name inside a JSON value is not one
    if (!nested && this.encrypted.values.includes(key)) return this.fromDatabase(LakesCrypto.decryptColumn(value));

    return this.fromDatabase(value, true);
  }
}
