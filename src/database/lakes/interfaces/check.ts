/** How one item of `lakes database --check` came out: success, a warning (it works, but look at it) or a failure (it doesn't work). */
export type CheckStatus = 'success' | 'warn' | 'fail';

/** One line of the report of `lakes database --check`. */
export interface CheckResult {
  status: CheckStatus;
  /** What was checked: "DB_DRIVER", "write database 1 (db.example.com:5432/shop)"... */
  item: string;
  /** What was found, and for a warning or a failure what to do; never a password. */
  message: string;
}

/** What a connection test reads from a database. */
export interface DatabaseProbe {
  database: string;
  user: string;
  /** pg_is_in_recovery(): the server is a standby that only reads. */
  readOnly: boolean;
  version: string;
  maxConnections: number;
  /** How long connecting and the query took, in milliseconds. */
  ms: number;
}

/** Opens one connection to `url`, waiting at most `waitSeconds`, reads a DatabaseProbe and closes it. */
export type ProbeDatabase = (url: string, waitSeconds: number) => Promise<DatabaseProbe>;
