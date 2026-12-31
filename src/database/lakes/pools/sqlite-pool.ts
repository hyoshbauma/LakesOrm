// sqlite-pool.ts: the connections of a SQLite database (DB_DRIVER=sqlite), through Bun's bun:sqlite
import { Database } from 'bun:sqlite';
import path from 'node:path';
import type { DriverPool, LakesPoolSettings, LakesPoolWaitTime, PoolDriver } from '../interfaces/pool';
import type { LakesResult, LakesTransactionClient } from '../interfaces/driver';
import { ConfigurationError, ConnectionError, LakesError } from '../tools/lakes-error';
import { SQLITE_MEMORY, sqlitePath, sqlitePrefixError } from './sqlite-path';

/**
 * What `lakes database --check` reads from a SQLite file, opened read-only so that the check changes nothing:
 * SQLite's version and the file's journal mode. A file that isn't a SQLite database is a SQLiteError.
 */
export function inspectSqlite(file: string): { version: string; journalMode: string } {
  // :memory: can't be opened read-only (and a new one is empty anyway)
  const db = file === SQLITE_MEMORY ? new Database(file) : new Database(file, { readonly: true });
  try {
    const { version } = db.query('SELECT sqlite_version() AS version').get() as { version: string };
    const { journal_mode } = db.query('PRAGMA journal_mode').get() as { journal_mode: string };
    return { version, journalMode: journal_mode };
  } finally {
    db.close();
  }
}

/** The file of a SQLite database that lives in memory, for tests and scripts. */
export { SQLITE_MEMORY, isSqliteFile, sqlitePath, sqlitePrefixError } from './sqlite-path';

/**
 * The SQL LakesORM writes, made ready for SQLite: every $1, $2... placeholder becomes ?1, ?2..., which
 * SQLite binds by number, and the statements are counted (split at the `;` outside quotes and comments).
 */
export function sqliteStatements(sql: string): { sql: string; count: number } {
  let out = '';
  let count = 0;
  let current = '';

  for (let i = 0; i < sql.length; i++) {
    const char = sql[i]!;

    // a quoted text or name: copied as it is ('it''s' doubles its quote)
    if (char === "'" || char === '"' || char === '`') {
      let end = i + 1;
      while (end < sql.length && !(sql[end] === char && sql[end + 1] !== char)) end += sql[end] === char ? 2 : 1;
      current += sql.slice(i, end + 1);
      i = end;
      continue;
    }
    // comments: -- to the end of the line, /* ... */
    if (char === '-' && sql[i + 1] === '-') {
      const end = sql.indexOf('\n', i);
      const stop = end < 0 ? sql.length : end;
      current += sql.slice(i, stop);
      i = stop - 1;
      continue;
    }
    if (char === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2);
      const stop = end < 0 ? sql.length : end + 2;
      current += sql.slice(i, stop);
      i = stop - 1;
      continue;
    }
    // $1 -> ?1
    if (char === '$' && /[0-9]/.test(sql[i + 1] ?? '')) {
      let end = i + 1;
      while (/[0-9]/.test(sql[end] ?? '')) end++;
      current += `?${sql.slice(i + 1, end)}`;
      i = end - 1;
      continue;
    }
    if (char === ';') {
      if (current.trim()) count++;
      out += `${current};`;
      current = '';
      continue;
    }
    current += char;
  }

  if (current.trim()) count++;
  return { sql: out + current, count };
}

/** A value as SQLite stores it: a date as ISO text, a JSON object or list as JSON text, undefined as null. */
export function sqliteValue(value: unknown): unknown {
  if (value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Uint8Array || value === null || typeof value !== 'object') return value;
  return JSON.stringify(value);
}

/**
 * A value read from SQLite as PostgreSQL's driver gives it, by the type the column was declared with
 * (SQLite keeps PostgreSQL's type names): BOOLEAN 1/0 as true/false, DATE as a Date at local midnight,
 * TIMESTAMP... and DATETIME as a Date (text without a time zone is UTC, as SQLite writes it), JSON and
 * JSONB parsed. A value that doesn't read as its type (text in a BOOLEAN column, a date that isn't one,
 * JSON that isn't valid) and a column with no declared type (an expression: COUNT(*), MAX(...)) stay as
 * SQLite gives them. Unlike pg, BIGINT and NUMERIC come back as numbers.
 */
export function fromSqlite(value: unknown, declaredType: string | null | undefined): unknown {
  if (value === null || value === undefined || !declaredType) return value;
  const type = declaredType.trim().toUpperCase();

  if (type.includes('BOOL')) {
    return value === 1 || value === 0 ? value === 1 : value;
  }
  if (typeof value !== 'string') return value;

  if (type === 'DATE') {
    // PostgreSQL's DATE: midnight, local time; a Date sent by the application is stored with its time
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (day) return new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]));
    const moment = /^\d{4}-\d{2}-\d{2}[T ]/.test(value) ? new Date(value) : undefined;
    return moment && !Number.isNaN(moment.getTime()) ? new Date(moment.getFullYear(), moment.getMonth(), moment.getDate()) : value;
  }
  if (type.startsWith('TIMESTAMP') || type.startsWith('DATETIME')) {
    // 2026-12-29T10:00:00.000Z (LakesORM), 2026-12-29 10:00:00 (SQLite's CURRENT_TIMESTAMP, UTC)
    // a date alone is midnight UTC; a time zone only counts after the time (2026-12-29 has none)
    const text = /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value.replace(' ', 'T');
    const zoned = /T\d{2}:\d{2}(:\d{2}(\.\d+)?)?([zZ]|[+-]\d{2}(:?\d{2})?)$/.test(text) ? text : `${text}Z`;
    const date = new Date(zoned);
    return Number.isNaN(date.getTime()) ? value : date;
  }
  if (type === 'JSON' || type === 'JSONB') {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}

// the rows of `statement` (`sql` on `db`), each value read by the type of its column (fromSqlite()). A name
// given twice (the id of two joined tables) holds the last column's value, so it takes the last column's type.
function typedRows(db: Database, sql: string, statement: { columnNames: string[]; declaredTypes: (string | null)[] }, rows: Record<string, unknown>[]): Record<string, unknown>[] {
  if (rows.length === 0) return rows;
  const names = columnNames(db, sql, statement);
  const types = new Map<string, string>();
  if (names) {
    statement.declaredTypes.forEach((type, index) => {
      const name = names[index]!;
      if (type) types.set(name, type); else types.delete(name);
    });
  } else {
    // the names can't be lined up with the types (RETURNING with a name given twice): only a type all the
    // columns of the statement agree on is used, so nothing is read by another column's type
    const declared = new Set(statement.declaredTypes.map((type) => type ?? ''));
    const only = declared.size === 1 ? [...declared][0] : '';
    if (only) for (const name of statement.columnNames) types.set(name, only);
  }
  if (types.size === 0) return rows;

  for (const row of rows) {
    for (const [name, type] of types) row[name] = fromSqlite(row[name], type);
  }
  return rows;
}

// the names of the statement's columns, in order. When a name is given twice, Bun's columnNames keeps it once
// and reorders the others, so they no longer line up with declaredTypes: the names are then read from the
// query in a subquery, where SQLite names the second id id:1 (prepared, never run). Undefined when that fails.
function columnNames(db: Database, sql: string, statement: { columnNames: string[]; declaredTypes: unknown[] }): string[] | undefined {
  if (statement.columnNames.length === statement.declaredTypes.length) return statement.columnNames;
  try {
    // on its own line, so a -- comment at the end can't hide the closing parenthesis
    const query = sql.trim().replace(/;\s*$/, '');
    return db.query(`SELECT * FROM (\n${query}\n)`).columnNames.map((name) => name.replace(/:\d+$/, ''));
  } catch {
    return undefined;
  }
}

// a read that sees only committed data (on its own connection to a file) and never waits for a transaction
const isRead = (sql: string) => /^\s*SELECT\b/i.test(sql);

// what the transaction commands are, once trimmed and in capitals
const BEGIN = /^BEGIN(\s+(DEFERRED|IMMEDIATE|EXCLUSIVE))?(\s+TRANSACTION)?$/;
const END = /^(COMMIT|END)(\s+TRANSACTION)?$/;
const ROLLBACK = /^ROLLBACK(\s+TRANSACTION)?$/;

/**
 * The turn of writing: SQLite takes one writer at a time, and bun:sqlite waits for a lock by blocking
 * the whole process, so the transaction holding it could never finish. Writers wait here instead, in
 * the order they came, without blocking: a transaction holds the turn from BEGIN to its COMMIT or
 * ROLLBACK, a write outside a transaction for its one statement.
 */
class WriteTurn {
  private held = false;
  private readonly queue: (() => void)[] = [];

  /** How many writes wait for their turn. */
  get waiting(): number {
    return this.queue.length;
  }

  /** Waits for the turn (at most `waitTime` seconds) and gives the function that hands it to the next writer. */
  async take(waitTime: LakesPoolWaitTime): Promise<() => void> {
    if (!this.held) {
      this.held = true;
      return this.giver();
    }

    await new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const take = () => { if (timer) clearTimeout(timer); resolve(); };
      this.queue.push(take);
      if (waitTime !== 'infinite') {
        timer = setTimeout(() => {
          const at = this.queue.indexOf(take);
          if (at >= 0) this.queue.splice(at, 1);
          reject(new ConnectionError(
            `LakesORM: a write waited ${waitTime} s for the SQLite database, which takes one writer at a time, while a `
            + `transaction kept it. Keep transactions short, or raise CONNECTION_WAIT_TIME (a number of seconds, or 'infinite')`,
            { code: 'SQLITE_BUSY' },
          ));
        }, waitTime * 1000);
      }
    });
    // the turn was handed over by the writer before: held stays true
    return this.giver();
  }

  // hands the turn to the next writer, once
  private giver(): () => void {
    let given = false;
    return () => {
      if (given) return;
      given = true;
      const next = this.queue.shift();
      if (next) next(); else this.held = false;
    };
  }
}

/**
 * The connections of one SQLite database, as a LakesPool uses a pg pool: query() and connect().
 *
 * - The file is opened at the first query, with the folder it is in already there; the DATABASE_URL paths give
 *   it, relative to the project's folder. Every connection turns on foreign keys (off by default in SQLite),
 *   and a file is in WAL mode, so reads go on while a transaction writes.
 * - Queries outside a transaction share one connection. A read (SELECT) runs at once; a write waits for its
 *   turn (WriteTurn), so it never runs inside another code path's open transaction, nor blocks on its lock.
 * - A transaction (connect(), then BEGIN) runs on a connection of its own, kept for the next transaction
 *   after: its BEGIN waits for the turn of writing, and holds it until COMMIT or ROLLBACK.
 * - `:memory:` is one connection: everything waits while a transaction runs.
 */
export class SqlitePool implements DriverPool {
  /** The longest SQLite waits for a lock held by another process (a migration in another terminal), in ms: it blocks the process meanwhile. */
  static readonly MAX_BUSY_MS = 5000;

  static readonly driver = 'sqlite';
  static readonly label = 'SQLite';
  static readonly supported = true;
  /** How long a write waits for a transaction to end when CONNECTION_WAIT_TIME is not set, in seconds. */
  static readonly defaultWaitTime: LakesPoolWaitTime = 5;
  static readonly waitTimeSetting = true;
  /** A SQLite database is one local file: one write database, no read replicas. */
  static readonly singleDatabase = true;

  /**
   * The file of a SQLite database: the connection string is the file's path, relative to the project's
   * folder (./database.db) or absolute (/var/data/app.db), or :memory: for a database in memory. A URL
   * (sqlite:..., postgres://...) is a ConfigurationError that says what to set.
   */
  static fileOf(connectionString: string): string {
    const prefixed = sqlitePrefixError(connectionString);
    if (prefixed) throw prefixed;
    const file = sqlitePath(connectionString);
    if (!file) {
      throw new ConfigurationError(
        "LakesORM: DB_DRIVER is sqlite, so the database must be a file: set DATABASE_URL=./database.db "
        + "(relative to the project's folder), or { file } in the writes of src/database/lakes/database-config.ts"
      );
    }
    return file === SQLITE_MEMORY ? file : path.resolve(process.cwd(), file);
  }

  static checkUrl(connectionString: string): void {
    SqlitePool.fileOf(connectionString);
  }

  /** A pool for the file of `settings.connectionString`; SSL settings are refused, a SQLite database being a local file. */
  static open(settings: LakesPoolSettings): SqlitePool {
    if (settings.ssl || settings.sslPath) {
      throw new ConfigurationError('LakesORM: SSL_MODE and SSL_PATH are for a PostgreSQL server; a SQLite database is a local file: remove them (DB_DRIVER=sqlite)');
    }
    return new SqlitePool(SqlitePool.fileOf(settings.connectionString), settings.size, settings.waitTime);
  }

  private shared?: Database;
  private readonly idle: Database[] = [];
  // the transaction connections given out and not back yet
  private lent = 0;
  /** @internal the turn of writing, shared by the pool and its transaction clients */
  readonly turn = new WriteTurn();
  /** Whether end() was called. */
  ending = false;

  /**
   * @param file The database file (absolute), or `:memory:`.
   * @param size How many idle transaction connections are kept open (CONNECTION_LIMIT).
   * @param waitTime How long a write waits for its turn (CONNECTION_WAIT_TIME).
   */
  constructor(readonly file: string, readonly size: number, readonly waitTime: LakesPoolWaitTime) {}

  /** Whether the database lives in memory: one connection for everything. */
  get memory(): boolean {
    return this.file === SQLITE_MEMORY;
  }

  /** Connections open now. */
  get totalCount(): number {
    return (this.shared ? 1 : 0) + this.idle.length + this.lent;
  }

  /** Open connections no query is running on. */
  get idleCount(): number {
    return (this.shared ? 1 : 0) + this.idle.length;
  }

  /** Writes waiting for their turn. */
  get waitingCount(): number {
    return this.turn.waiting;
  }

  /** Runs one query (or several statements without parameters) outside a transaction. */
  async query(sql: string, params: unknown[] = []): Promise<LakesResult | LakesResult[]> {
    // on a file, a read sees only committed data: it never waits; anything else waits for its turn
    if (!this.memory && isRead(sql)) return runOn(this.sharedConnection(), sql, params);

    const give = await this.turn.take(this.waitTime);
    try {
      // taken after the wait: DB.disconnect() may have closed the database meanwhile
      return runOn(this.sharedConnection(), sql, params);
    } finally {
      give();
    }
  }

  /** A connection for a transaction (its BEGIN waits for the turn of writing): give it back with release(). */
  async connect(): Promise<LakesTransactionClient> {
    if (this.ending) throw new LakesError('LakesORM: the SQLite database was closed (DB.disconnect()); the next query opens it again');
    if (this.memory) return new SqliteClient(this, this.sharedConnection());

    const db = this.idle.pop() ?? this.openConnection();
    this.lent++;
    return new SqliteClient(this, db);
  }

  /** @internal a transaction connection comes back: kept open for the next transaction, or closed when `close` or too many are idle */
  giveBack(db: Database, close: boolean): void {
    if (db === this.shared) return;
    this.lent--;
    if (close || this.ending || this.idle.length >= this.size) db.close();
    else this.idle.push(db);
  }

  /** Closes every connection; the next query of LakesORM opens a new pool. */
  async end(): Promise<void> {
    this.ending = true;
    for (const db of this.idle.splice(0)) db.close();
    this.shared?.close();
    this.shared = undefined;
  }

  // the connection of the queries outside a transaction (the only one for :memory:)
  private sharedConnection(): Database {
    if (this.ending) throw new LakesError('LakesORM: the SQLite database was closed (DB.disconnect()); the next query opens it again');
    return this.shared ??= this.openConnection();
  }

  // a new connection, with foreign keys on, WAL for a file, and how long SQLite itself waits for another process's lock
  private openConnection(): Database {
    const db = new Database(this.file, { create: true });
    const busy = this.waitTime === 'infinite' ? SqlitePool.MAX_BUSY_MS : Math.min(Math.round(this.waitTime * 1000), SqlitePool.MAX_BUSY_MS);
    db.run('PRAGMA foreign_keys = ON');
    db.run(`PRAGMA busy_timeout = ${busy}`);
    if (!this.memory) db.run('PRAGMA journal_mode = WAL');
    return db;
  }
}

/** The connection of one transaction: BEGIN takes the turn of writing, COMMIT or ROLLBACK hands it on. */
class SqliteClient implements LakesTransactionClient {
  private give?: () => void;
  private released = false;

  constructor(private readonly pool: SqlitePool, private readonly db: Database) {}

  async query(sql: string, params: unknown[] = []): Promise<LakesResult | LakesResult[]> {
    if (this.released) throw new LakesError('LakesORM: a query ran on a transaction connection after it was given back');
    const command = sql.trim().replace(/;$/, '').trim().toUpperCase();

    if (BEGIN.test(command)) {
      this.give ??= await this.pool.turn.take(this.pool.waitTime);
      try {
        // IMMEDIATE: the write lock is taken now, never upgraded later (which could fail half way)
        this.db.run('BEGIN IMMEDIATE');
      } catch (error) {
        this.handOn();
        throw error;
      }
      return { rows: [], rowCount: null };
    }

    const ends = END.test(command);
    const rollsBack = ROLLBACK.test(command);
    try {
      const result = runOn(this.db, sql, params);
      if (ends) this.handOn();
      return result;
    } finally {
      // a failed ROLLBACK leaves the client broken: release() closes it and hands the turn on
      if (rollsBack) this.handOn();
    }
  }

  release(broken?: boolean | Error): void {
    if (this.released) return;
    this.released = true;
    // a transaction still open is ended: closing a file connection rolls it back; :memory: can't be closed
    const open = this.db.inTransaction;
    if (open && this.pool.memory) {
      try { this.db.run('ROLLBACK'); } catch { /* the connection is broken either way */ }
    }
    this.handOn();
    this.pool.giveBack(this.db, Boolean(broken) || open);
  }

  // the turn of writing goes to the next writer
  private handOn(): void {
    this.give?.();
    this.give = undefined;
  }
}

// runs `sql` on `db`: one statement gives its result; several (only without parameters, like PostgreSQL)
// run together and give one result
function runOn(db: Database, sql: string, params: unknown[]): LakesResult {
  const { sql: text, count } = sqliteStatements(sql);

  if (count > 1) {
    if (params.length > 0) {
      throw new LakesError('LakesORM: a query with parameters must be one statement: send the statements one at a time');
    }
    const { changes } = db.run(text);
    return { rows: [], rowCount: changes };
  }

  const statement = db.query(text);
  const values = params.map(sqliteValue) as never[];
  // a statement with columns gives rows (SELECT, ... RETURNING); any other gives how many rows it changed
  if (statement.columnNames.length > 0) {
    // declaredTypes is known once the statement ran
    const rows = typedRows(db, text, statement, statement.all(...values) as Record<string, unknown>[]);
    return { rows, rowCount: rows.length };
  }
  const { changes } = statement.run(...values);
  return { rows: [], rowCount: changes };
}

SqlitePool satisfies PoolDriver;
