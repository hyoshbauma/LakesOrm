// builder-core.ts
import { LakesPool } from "../tools/lakes-pool";
import type { LakesHydrator } from "../hydrator/lakes-hydrator";
import type { LakesOrm } from "../interfaces/driver";

/**
 * A column used as a value, where a write would otherwise take a parameter:
 * `update({ total: column('users.credit') })` writes `total = users.credit`.
 * The name is typed, so only a column of the query can be given, never raw SQL.
 */
export class ColumnRef<C extends string = string> {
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

  /** Where queries run (the pool, or the open transaction), with the hydrator of this table. */
  protected readonly connection = LakesPool.connection(() => ({ values: this.encryptedColumns, ids: this.encryptedIds, table: this.tableName }));

  /** Names, rows, encryption and the checks of what goes into the SQL. */
  protected get hydrator(): LakesHydrator { return this.connection.hydrator; }

  /** The driver and where queries run (tests replace it with a fake). */
  protected get lakesOrm(): LakesOrm { return this.connection.lakesOrm; }
  protected set lakesOrm(lakesOrm: LakesOrm) { this.connection.lakesOrm = lakesOrm; }

  /** DB_DRIVER from .env when the builder was made. */
  get driver(): string { return this.connection.driver; }

  withTimestamps(on: boolean): this {
    this.touchesUpdatedAt = on;
    return this;
  }

  withEncryptedIds(columns: string[]): this {
    this.encryptedIds = columns.map((column) => this.hydrator.camelToSnakeCase(column));
    return this;
  }
}
