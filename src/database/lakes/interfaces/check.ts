/** How one item of `lakes database --check` came out: success, a warning (it works, but look at it) or a failure (it doesn't work). */
export type CheckStatus = 'success' | 'warn' | 'fail';

/** One line of the report of `lakes database --check`. */
export interface CheckResult {
  /** Success, warning or failure. */
  status: CheckStatus;
  /** What was checked: "DB_DRIVER", "write database 1 (db.example.com:5432/shop)"... */
  item: string;
  /** What was found, and for a warning or a failure what to do; never a password. */
  message: string;
}

/** What a connection test reads from a database. */
export interface DatabaseProbe {
  /** The driver it was read with: pgsql when left out. */
  driver?: 'pgsql' | 'sqlite';
  /** current_database(): the database connected to; for SQLite, its file (or :memory:). */
  database: string;
  /** current_user: the user connected as. */
  user: string;
  /** pg_is_in_recovery(): the server is a standby that only reads; for SQLite, the file (or its folder) can't be written. */
  readOnly: boolean;
  /** server_version: '17.2'. */
  version: string;
  /** max_connections: how many connections the server accepts in all. */
  maxConnections: number;
  /** How long connecting and the query took, in milliseconds. */
  ms: number;
  /** SQLite: the file is not there yet (the first migration makes it). */
  missing?: boolean;
  /** SQLite: its journal mode (wal once LakesORM opened it). */
  journalMode?: string;
}

/** Opens one connection to `url`, waiting at most `waitSeconds`, reads a DatabaseProbe and closes it. */
export type ProbeDatabase = (url: string, waitSeconds: number) => Promise<DatabaseProbe>;
