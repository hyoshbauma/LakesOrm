/**
 * A database given by its parts: what `bun run lakes database --config` writes by default.
 * The fields take environment variables as they are (`process.env.DB_HOST`): a missing one is a
 * ConfigurationError at the first query that needs this database, which names it.
 */
export interface DatabaseHostConfig {
  /** The server's host name or IP address. */
  host: string | undefined;
  /** The server's port: 5432 when it is left out or empty. */
  port?: number | string;
  /** The user name. */
  username: string | undefined;
  /** The password; left out or empty for a user without one. */
  password?: string;
  /** The name of the database. */
  database: string | undefined;
}

/** A database given by its connection string: `postgres://user:password@host:5432/database`. */
export interface DatabaseUrlConfig {
  /** The connection string; special characters of the user name and password percent-encoded. */
  url: string | undefined;
}

/** A SQLite database (DB_DRIVER=sqlite): its file, relative to the project's folder (./data/app.db), or :memory:. */
export interface DatabaseFileConfig {
  /** The database file; created, with its tables, by the first migration. Its folder must exist. */
  file: string | undefined;
}

/** One database of database-config.ts: by its parts (the default), by its URL, or a SQLite file. */
export type DatabaseConnectionConfig = DatabaseHostConfig | DatabaseUrlConfig | DatabaseFileConfig;

/**
 * What the project's src/database/lakes/database-config.ts gives LakesORM (made by
 * `bun run lakes database --config`), loaded by LakesPool. A setting left out, or empty (an
 * environment variable that is not set), falls back to the variable of .env.
 */
export interface DatabaseConfig {
  /** The driver: pgsql (PostgreSQL) or sqlite. Not set: DB_DRIVER of .env. */
  driver?: string;
  /**
   * The key of encrypted columns and ids: 32 random bytes, base64-encoded (`bun run lakes key -g`
   * writes APP_KEY in .env). Not set: APP_KEY of .env; a project without encryption needs none.
   */
  appKey?: string | null;
  /** How many connections each pool keeps open at most: a whole number, 1 or more. Not set: CONNECTION_LIMIT of .env, else 15. */
  connectionLimit?: number | string;
  /**
   * How long a query waits for a connection, in seconds, or 'infinite' (pgsql). Not set:
   * CONNECTION_WAIT_TIME of .env, else 'infinite'.
   */
  connectionWaitTime?: number | string;
  /**
   * Whether the connections use SSL/TLS: true (the server's certificate is verified) or false. Not set:
   * SSL_MODE of .env, else the driver's default (no SSL, unless the URL has sslmode=..., which comes first).
   */
  sslMode?: boolean | string;
  /**
   * The CA certificate (a .pem or .crt file, PEM or DER) the server's certificate is verified against, when the server's
   * certificate is not signed by a known authority (a cloud provider's CA, a self-signed one). A relative
   * path is from the project's folder. Setting it turns SSL on (with sslMode left out). Not set: SSL_PATH of .env.
   */
  sslPath?: string;
  /**
   * The primary databases: inserts, updates, deletes, schema changes, migrations, DB.rawQuery() and
   * transactions run on the first one; when it can't be reached, the next queries go to the next one
   * (failover). A database whose host, username and database (or url) are all not set is left out;
   * with none left (or the list empty, or left out), every query is a ConfigurationError: DATABASE_URL
   * is not used in its place.
   */
  writes?: DatabaseConnectionConfig[];
  /**
   * The read replicas: SELECT queries go to them first, in turn (one with 60% of its connections in use
   * is busy, and skipped); to the write
   * database only when they are all busy, and never on more than half of its connections, so the rest
   * stay free for writes. The standby writes take no reads. A replica whose
   * host, username or database is not set is left out (with a warning when only some of them are), and
   * so is one whose port or URL is wrong: with none left, reads go where the writes go.
   */
  replicas?: DatabaseConnectionConfig[];
  /**
   * Sticky reads (on when left out): LakesPool sends every read made within `stickySeconds` of a write
   * to the write database, so it sees that write even if the replicas have not received it yet; the
   * application has nothing to call. False: reads always go to the replicas (use usePrimary() where a
   * read needs it).
   */
  sticky?: boolean;
  /** How long after a write the reads go to the write database, in seconds; 10 when left out. */
  stickySeconds?: number;
}

/** How `lakes database --config` gives each database: by its parts (the default), or by its URL (--url). */
export type DatabaseConfigStyle = 'host' | 'url' | 'sqlite';

/** What `lakes database --config` wrote. */
export interface DatabaseConfigWritten {
  /** The file written. */
  path: string;
  /** Whether a file that was there was replaced (--force). */
  replaced: boolean;
}

/** What `lakes database --config --remove-replicas` did to an existing database-config.ts. */
export interface DatabaseReplicasRemoved {
  /** The file. */
  path: string;
  /** Whether the file was there: when it is not, nothing was changed. */
  found: boolean;
  /** Whether its `replicas` list held something that was removed (false: it was already empty, or left out). */
  removed: boolean;
  /** The environment variables the removed replicas read, which the rest of the file does not read. */
  variables: string[];
  /** The environment variables the rest of the file still reads: they stay in .env. */
  used: string[];
}
