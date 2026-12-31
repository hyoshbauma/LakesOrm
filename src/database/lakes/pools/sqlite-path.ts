// sqlite-path.ts: how a SQLite database is given: DATABASE_URL is its file's path (./database.db), or :memory:
import { ConfigurationError } from '../tools/lakes-error';

export const SQLITE_MEMORY = ':memory:';

// a URL scheme (postgres://, sqlite:, mysql://): a SQLite database is given by its file's path, never a URL.
// A Windows drive (C:\data\app.db) is a path, and so is :memory:
const URL_SCHEME = /^(?![A-Za-z]:[\\/])[A-Za-z][A-Za-z0-9+.-]*:/;

/**
 * The path a SQLite DATABASE_URL gives: ./database.db, /var/data/app.db, :memory:; undefined for an empty
 * value or a URL (postgres://..., sqlite:...).
 */
export function sqlitePath(value: string | undefined): string | undefined {
  const text = value?.trim();
  if (!text || (text !== SQLITE_MEMORY && URL_SCHEME.test(text))) return undefined;
  return text;
}

/** Whether a DATABASE_URL reads as a SQLite file: :memory:, or a path ending in .db, .db3, .sqlite or .sqlite3. */
export function isSqliteFile(value: string | undefined): boolean {
  const file = sqlitePath(value);
  return file !== undefined && (file === SQLITE_MEMORY || /\.(db3?|sqlite3?)$/i.test(file));
}

/** The error of a DATABASE_URL given as sqlite:<file>: the file is given as is. */
export function sqlitePrefixError(value: string): ConfigurationError | undefined {
  const match = /^sqlite:(?:\/\/)?(.*)$/i.exec(value.trim());
  if (!match) return undefined;
  return new ConfigurationError(
    `LakesORM: a SQLite DATABASE_URL is the file's path, without the sqlite: prefix: set DATABASE_URL=${match[1]!.trim() || './database.db'} (and DB_DRIVER=sqlite)`
  );
}
