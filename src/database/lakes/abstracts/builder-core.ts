// builder-core.ts
// BuilderCore, the base class of every query and schema builder, and ColumnRef / column(), a column
// used as a write value.
import { LakesPool } from "../pools/lakes-pool";
import type { LakesHydrator } from "../hydrator/lakes-hydrator";
import type { LakesOrm } from "../interfaces/driver";
import type { Dialect } from "../interfaces/dialect";
import type { LockMode, LockOptions } from "../interfaces/lock";
import { LakesError } from "../tools/lakes-error";

/**
 * A column used as a value, where a write would otherwise take a parameter:
 * `update({ total: column('users.credit') })` writes `total = users.credit`.
 * The name is typed, so only a column of the query can be given, never raw SQL.
 */
export class ColumnRef<C extends string = string> {
  // `name`: the column, bare or table-prefixed; qualified and checked when the SQL is written
  constructor(readonly name: C) {}
}

/** A column as a value: `column('users.credit')`. A bare name is a column of the updated table. */
export function column<C extends string>(name: C): ColumnRef<C> {
  return new ColumnRef(name);
}

/**
 * What every query and schema builder has: the table's settings, the connection its queries run on
 * (a LakesPool, with the LakesHydrator of the table), and the fluent settings shared by all builders.
 */
export abstract class BuilderCore {
  /** The table's name, in snake_case: each builder sets it in its constructor. */
  protected abstract tableName: string;

  // the table's settings, read by the hydrator on every use: the encrypted columns and ids (snake_case),
  // and whether an update sets updated_at = NOW()
  protected encryptedColumns: string[] = [];
  protected encryptedIds: string[] = [];
  protected touchesUpdatedAt: boolean = true;
  // the model's hidden columns (snake_case), left out of the rows, and those makeVisible() brings back
  protected hiddenColumns: string[] = [];
  protected visibleColumns: string[] = [];

  /** Where queries run (the pool, or the open transaction), with the hydrator of this table. */
  protected readonly connection = LakesPool.connection(() => ({ values: this.encryptedColumns, ids: this.encryptedIds, table: this.tableName, hidden: this.hiddenInRows() }));

  /** The columns (snake_case) the hydrator leaves out of the rows of this builder. */
  protected hiddenInRows(): string[] {
    return this.hiddenColumns.filter((column) => !this.visibleColumns.includes(column));
  }

  /** Names, rows, encryption and the checks of what goes into the SQL. */
  protected get hydrator(): LakesHydrator { return this.connection.hydrator; }

  /** The SQL that differs between databases, for the driver of the connection. */
  protected get dialect(): Dialect { return this.connection.dialect; }

  // the row-lock call, as the messages name it
  protected static lockCall(mode: LockMode): string {
    return mode === 'update' ? 'lockForUpdate()' : 'sharedLock()';
  }

  // the options of lockForUpdate() / sharedLock() that can't go together
  protected checkLockOptions(mode: LockMode, options: LockOptions): void {
    if (options.noWait && options.skipLocked) {
      throw new LakesError(`LakesORM: ${BuilderCore.lockCall(mode)}: give noWait or skipLocked, not both: noWait fails when a row is locked, skipLocked leaves it out`);
    }
  }

  // a lock holds until the transaction ends: outside one it would end with the query
  protected checkLockInTransaction(mode: LockMode | undefined): void {
    if (!mode || LakesPool.inTransaction()) return;

    throw new LakesError(
      `LakesORM: ${BuilderCore.lockCall(mode)} locks rows until the transaction ends, and no transaction is open here, so the lock would end `
      + `with the query. Run it inside DB.transaction(async () => { ... }), or after DB.beginTransaction()`
    );
  }

  /** The driver and where queries run (tests replace it with a fake). */
  protected get lakesOrm(): LakesOrm { return this.connection.lakesOrm; }
  // tests set a fake driver ({ driver, db: { query } }) to capture the SQL
  protected set lakesOrm(lakesOrm: LakesOrm) { this.connection.lakesOrm = lakesOrm; }

  /** DB_DRIVER from .env when the builder was made. */
  get driver(): string { return this.connection.driver; }

  /** Whether updates set updated_at = NOW() (the model's `timestamps`; on by default). */
  withTimestamps(on: boolean): this {
    this.touchesUpdatedAt = on;
    return this;
  }

  /** The model's encrypted id columns: encrypted in writes and conditions, decrypted in rows. */
  withEncryptedIds(columns: string[]): this {
    this.encryptedIds = columns.map((column) => this.hydrator.camelToSnakeCase(column));
    return this;
  }

  /** The model's hidden columns: never in the rows this builder returns, unless makeVisible() names them. */
  withHidden(columns: string[]): this {
    this.hiddenColumns = columns.map((column) => this.hydrator.camelToSnakeCase(column));
    return this;
  }

  /**
   * Put hidden columns back in the rows of this query, for the one place that needs them:
   * `userTable.where('email', email).makeVisible('password').first()`.
   */
  makeVisible(...columns: string[]): this {
    this.visibleColumns.push(...columns.map((column) => this.hydrator.sqlName(column)));
    return this;
  }
}
