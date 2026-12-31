import type { RelationshipType } from "../types/type-db";
import type { LockOptions } from "./lock";

/**
 * A relationship between two tables, typed by their interfaces: `Source` is
 * the interface of the model that declares it, `Target` the interface of the
 * related model. `hasMany(OrderTable, 'userId')` on `UserTable` is a
 * `belongsTo<User, Order>`.
 *
 * Both default to `any`, so a relation written by hand (`belongsTo` or
 * `belongsTo<Order>`) keeps working.
 */
export interface belongsTo<Source extends object = any, Target extends object = any> {
  type: RelationshipType; // e.g., 'one', 'many'
  foreignKey: string;    // The actual database foreign key column name
  isInverse?: boolean;    // True if this relationship is the "many" side of a 1:N link
  targetModel : Object;    // The name/class of the related model
  /** The column of the declaring table the foreign key points at; 'id' when not set. */
  tableKey? : string
  name?: string           // the key the related rows are attached under; the related table's name when not set
  sourceModel?: Object    // the model that declared the relation (set by hasMany / hasOne / belongsTo)

  // type only, never set: they carry Source and Target, so a relation between
  // two other tables is refused at compile time
  readonly __source?: (row: Source) => Source;
  readonly __target?: (row: Target) => Target;
}

/** A relationship from the table with interface `Source` to the table with interface `Target`. */
export type Relation<Source extends object = any, Target extends object = any> = belongsTo<Source, Target>;

/** A relationship the table with interface `T` can load: declared on it, or pointing at it. */
export type RelationOf<T extends object> = Relation<T, any> | Relation<any, T>;

// the model on the other side of a relation: it loads its own rows
export interface RelatedQueryModel {
  /** The related model's table (SQL name). */
  tableName: string;
  /** The related model's hidden columns. */
  hidden?: string[];
  /** A SELECT on the related table: what loads its rows. */
  selectQuery(): {
    usePrimary(): unknown;
    makeVisible?(...columns: string[]): unknown;
    lockForUpdate?(options: LockOptions): unknown;
    sharedLock?(options: LockOptions): unknown;
    whereIn(column: string, values: unknown[]): { execute(): Promise<Record<string, unknown>[]> };
  };
}
