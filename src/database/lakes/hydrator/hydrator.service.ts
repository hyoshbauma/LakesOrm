import { naming as defaultNaming, type LakesNamingStrategy } from '../tools/lakes-naming';
import { RowMapper } from './row-mapper';
import type { EncryptedColumns } from '../interfaces/encryption';

export type { EncryptedColumns } from '../interfaces/encryption';

const NO_ENCRYPTED_COLUMNS: EncryptedColumns = { values: [], ids: [] };

/**
 * Turns database rows into application rows (hydrate) and back (dehydrate). It is made of two parts:
 * - a LakesNamingStrategy: snake_case column names ↔ camelCase keys;
 * - a RowMapper: one row at a time, using the naming, the table's encrypted columns and
 *   LakesCrypto (APP_KEY, the encryption of columns and ids).
 */
export class HydratorService {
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

  /** A row to write: snake_case keys, encrypted columns and ids encrypted. */
  dehydrate(row: Record<string, unknown>): Record<string, unknown> {
    return this.rows.toDatabase(row);
  }

  /** The column name (snake_case) of a key. */
  column(key: string): string {
    return this.naming.toSnake(key);
  }
}
