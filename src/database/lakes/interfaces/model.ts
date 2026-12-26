import type { ColumnNames } from '../types/type-db';

/** What a model class would declare, for a table queried without one. */
export interface TableOptions<T> {
  /** The primary key column; 'id' unless given. */
  primaryKey?: ColumnNames<T>;
  /** Columns stored encrypted. */
  encryptedColumns?: ColumnNames<T>[];
  /** Id columns stored encrypted (needs APP_KEY). */
  encryptedIds?: ColumnNames<T>[];
  /** Columns left out of every row read back (makeVisible() brings them back). */
  hidden?: ColumnNames<T>[];
  /** Whether updates set updated_at = NOW(); false unless given, since the table may have no such column. */
  timestamps?: boolean;
}

/** One page of rows, as returned by paginate(). */
export interface Paginated<T> {
  data: T[];
  total: number;
  perPage: number;
  currentPage: number;
  lastPage: number;
}
