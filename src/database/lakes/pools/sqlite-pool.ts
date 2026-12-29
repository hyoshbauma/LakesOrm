// sqlite-pool.ts: the connections of a SQLite database (DB_DRIVER=sqlite), through Bun's bun:sqlite
import { Database } from 'bun:sqlite';
import type { DriverPool, LakesPoolWaitTime } from '../interfaces/pool';
import type { LakesResult, LakesTransactionClient } from '../interfaces/driver';
import { ConnectionError, LakesError } from '../tools/lakes-error';

/** The file of a SQLite database that lives in memory, for tests and scripts. */
export const SQLITE_MEMORY = ':memory:';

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
 * - The file is opened at the first query, with the folder it is in already there; `sqlite:` URLs give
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
    const db = this.sharedConnection();
    // on a file, a read sees only committed data: it never waits; anything else waits for its turn
    if (!this.memory && isRead(sql)) return runOn(db, sql, params);

    const give = await this.turn.take(this.waitTime);
    try {
      return runOn(db, sql, params);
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
    const rows = statement.all(...values) as Record<string, unknown>[];
    return { rows, rowCount: rows.length };
  }
  const { changes } = statement.run(...values);
  return { rows: [], rowCount: changes };
}
