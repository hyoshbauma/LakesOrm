import { ColumnEncryption } from '../tools/column-encryption';
import { naming as defaultNaming, type NamingStrategy } from '../tools/naming';
import { RowMapper, type EncryptedColumns } from './row-mapper';

export type { EncryptedColumns } from './row-mapper';

const NO_ENCRYPTED_COLUMNS: EncryptedColumns = { values: [], ids: [] };

/**
 * Turns database rows into application rows (hydrate) and back (dehydrate). It is made of three parts:
 * - a NamingStrategy: snake_case column names ↔ camelCase keys;
 * - a ColumnEncryption: APP_KEY, the encryption of columns and ids;
 * - a RowMapper: one row at a time, using the two others and the table's encrypted columns.
 */
export class Hydrator {
  /**
   * @param columns The table's encrypted columns, read on every use: a model sets them after it was made.
   */
  constructor(
    private readonly columns: () => EncryptedColumns = () => NO_ENCRYPTED_COLUMNS,
    readonly encryption: ColumnEncryption = new ColumnEncryption(),
    readonly naming: NamingStrategy = defaultNaming,
  ) {}

  /** The row mapper of the table's current encrypted columns. */
  get rows(): RowMapper {
    return new RowMapper(this.columns(), this.encryption, this.naming);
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
