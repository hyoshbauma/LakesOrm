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
  /** current_database(): the database connected to. */
  database: string;
  /** current_user: the user connected as. */
  user: string;
  /** pg_is_in_recovery(): the server is a standby that only reads. */
  readOnly: boolean;
  /** server_version: '17.2'. */
  version: string;
  /** max_connections: how many connections the server accepts in all. */
  maxConnections: number;
  /** How long connecting and the query took, in milliseconds. */
  ms: number;
}

/** Opens one connection to `url`, waiting at most `waitSeconds`, reads a DatabaseProbe and closes it. */
export type ProbeDatabase = (url: string, waitSeconds: number) => Promise<DatabaseProbe>;
