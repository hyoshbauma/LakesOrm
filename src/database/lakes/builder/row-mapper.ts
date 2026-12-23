// row-mapper.ts
import { ColumnEncryption } from '../tools/column-encryption';
import { naming, type NamingStrategy } from '../tools/naming';

/** The columns of a table stored encrypted, in snake_case. */
export interface EncryptedColumns {
  /** Values encrypted with a random IV: read back, never searched. */
  values: string[];
  /** Ids encrypted deterministically: equal ids give equal ciphertexts, so they can still be compared and joined. */
  ids: string[];
}

/**
 * Turns a row of the application (camelCase, plain values) into a row of the database
 * (snake_case, encrypted columns encrypted), and back.
 */
export class RowMapper {
  constructor(
    private readonly encrypted: EncryptedColumns,
    private readonly encryption: ColumnEncryption,
    private readonly names: NamingStrategy = naming,
  ) {}

  /** A row to write: snake_case keys, encrypted columns and ids encrypted. */
  toDatabase(row: Record<string, unknown>): Record<string, unknown> {
    const result: Record<string, unknown> = {};

    for (const key of Object.keys(row)) {
      const column = this.names.toSnake(key);

      if (this.encrypted.ids.includes(column)) {
        result[column] = this.encryption.encryptId(row[key]);
      } else if (this.encrypted.values.includes(column)) {
        result[column] = this.encryption.encrypt(row[key] as string);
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
    if (value instanceof Date) return value;

    if (Array.isArray(value)) {
      return value.map((item) => this.fromDatabase(item, nested)) as T;
    }

    if (value === null || typeof value !== 'object') return value;

    return Object.fromEntries(
      Object.entries(value).map(([key, column]) => [this.names.toCamel(key), this.readColumn(key, column, nested)]),
    ) as T;
  }

  /** Each row of a list, as fromDatabase() returns it. */
  fromDatabaseList<T>(rows: T[]): T[] {
    return rows.map((row) => this.fromDatabase(row));
  }

  private readColumn(key: string, value: unknown, nested: boolean): unknown {
    // encrypted ids are columns of the row itself, not keys inside a JSON value
    if (!nested && this.encrypted.ids.includes(key)) return this.encryption.decryptId(value);

    if (this.encrypted.values.includes(key)) return this.fromDatabase(this.encryption.decrypt(value));

    return this.fromDatabase(value, true);
  }
}
