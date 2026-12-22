// column-ref.ts
import type { CompatibleColumnNames, WritableKeys } from "../types/type-db";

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
 * What update() may write: a writable column of the updated table O, set to a value
 * of its type or to a column of the query J with that type, `column('users.credit')`.
 */
export type UpdateValues<O, J> = {
  [K in WritableKeys<O>]?: O[K] | ColumnRef<CompatibleColumnNames<J, O[K]> | `${string}.${CompatibleColumnNames<J, O[K]>}`>
};
