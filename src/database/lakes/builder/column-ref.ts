// column-ref.ts

/**
 * A column used as a value, where a write would otherwise take a parameter:
 * `update({ total: column('users.credit') })` writes `total = users.credit`.
 * Eloquent writes this with DB::raw('users.credit'); here the name is typed,
 * so only a column of the query can be given, never raw SQL.
 */
export class ColumnRef<C extends string = string> {
  constructor(readonly name: C) {}
}

/** A column as a value: `column('users.credit')`. A bare name is a column of the updated table. */
export function column<C extends string>(name: C): ColumnRef<C> {
  return new ColumnRef(name);
}
