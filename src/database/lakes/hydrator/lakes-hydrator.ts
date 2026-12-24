import { naming as defaultNaming, type LakesNamingStrategy } from '../tools/lakes-naming';
import { RowMapper } from './row-mapper';
import { LakesCrypto } from '../tools/lakes-crypto';
import type { EncryptedColumns } from '../interfaces/encryption';

export type { EncryptedColumns } from '../interfaces/encryption';

const NO_ENCRYPTED_COLUMNS: EncryptedColumns = { values: [], ids: [] };

/**
 * Turns database rows into application rows (hydrate) and back (convertKeysToSnakeCase), and encrypts
 * and decrypts values. It is made of:
 * - a LakesNamingStrategy: snake_case column names ↔ camelCase keys (camelToSnakeCase());
 * - a RowMapper: one row at a time, using the naming, the table's encrypted columns and LakesCrypto;
 * - LakesCrypto, with the APP_KEY of the environment: cipher(), dbEncryption() / decryptValue() for
 *   encrypted columns, encryptId() / decryptId() for encrypted ids.
 */
export class LakesHydrator {
  /**
   * @param columns The table's encrypted columns, read on every use: a model sets them after it was made.
   */
  constructor(
    private readonly columns: () => EncryptedColumns = () => NO_ENCRYPTED_COLUMNS,
    readonly naming: LakesNamingStrategy = defaultNaming,
  ) {}

  /** The row mapper of the table's current encrypted columns. */
  get rows(): RowMapper {
    return new RowMapper(this.columns(), this.naming);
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
    return this.rows.toDatabase(row);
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
}
