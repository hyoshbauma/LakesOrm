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
  /** The rows of this page. */
  data: T[];
  /** How many rows there are in all. */
  total: number;
  /** The page size asked for. */
  perPage: number;
  /** This page's number, from 1. */
  currentPage: number;
  /** The number of the last page (1 when there are no rows). */
  lastPage: number;
}
