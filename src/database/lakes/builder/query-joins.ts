// joins.ts
import type { DatabaseSchema } from "../interfaces/schema";
import type { BuiltQuery } from "../interfaces/structure";
import type { ColumnNames, ColumnType, CompatibleColumnNames, JoinedTables, Nullable, QualifiedColumn, QualifiedType } from "../types/type-db";
import { QueryBuilder } from "./query-builder";
import { ColumnRef } from "./column-ref";
import type { CamelizeKeys } from "../types/type-case";
import type { WritableKeys } from "../types/type-db";

/** The operators a join condition can use. */
export type JoinOperator = '=' | '!=' | '<' | '>' | '<=' | '>=';

/** A model to join: an instance, or its class. Matched on fromQuery() so its row type R is inferred. */
type JoinableModel<R extends object> = { fromQuery(): QueryBuilder<R> };
export type JoinTarget<R extends object> = JoinableModel<R> | (new () => JoinableModel<R>);

/** A column of R, bare or table-prefixed, whose type matches V: what the other side of `ON` may be. */
export type JoinColumn<R, V> = CompatibleColumnNames<R, V> | `${string}.${CompatibleColumnNames<R, V>}`;

/**
 * What update() on a join may write: a writable column of the updated table O,
 * set to a value of its type or to a column of the query with that type,
 * `column('users.credit')`.
 */
export type JoinUpdate<O, J> = {
  [K in WritableKeys<O>]?: O[K] | ColumnRef<JoinColumn<J, O[K]>>
};


// Extended query builder with join support
export class JoinableQueryBuilder<T extends object, S extends object = DatabaseSchema, O extends object = T>
  extends QueryBuilder<T, S> {

  // the joins as parts, so update() can turn them into FROM + WHERE
  private joinParts: { kind: string; table: string; on?: string }[] = [];

  // ---------------------------------------------------------------------------
  // Eloquent joins: join(model, first, operator?, second)
  // ---------------------------------------------------------------------------

  /**
   * INNER JOIN, as Eloquent's join(): the rows that match on both sides.
   * `first` is a column of the rows so far, `second` a column of `related`;
   * bare names get their table in front. Without an operator it is `=`.
   *
   *   orderTable.join(userTable, 'orders.userId', '=', 'users.id')
   *   orderTable.join(userTable, 'userId', 'id')
   */
  join<R extends object, K extends QualifiedColumn<T>>(related: JoinTarget<R>, first: K, second: JoinColumn<R, QualifiedType<T, K>>): JoinableQueryBuilder<JoinedTables<T, R>, S, O>;
  join<R extends object, K extends QualifiedColumn<T>>(related: JoinTarget<R>, first: K, operator: JoinOperator, second: JoinColumn<R, QualifiedType<T, K>>): JoinableQueryBuilder<JoinedTables<T, R>, S, O>;
  join(related: JoinTarget<object>, first: string, ...rest: string[]): unknown {
    return this.joinModel('INNER JOIN', related, first, rest);
  }

  /**
   * LEFT JOIN: every row so far, with the related columns or null.
   * Also takes a schema key, as before: leftJoin('user', 'userId', 'id').
   */
  leftJoin<R extends object, K extends QualifiedColumn<T>>(related: JoinTarget<R>, first: K, second: JoinColumn<R, QualifiedType<T, K>>): JoinableQueryBuilder<JoinedTables<T, Nullable<R>>, S, O>;
  leftJoin<R extends object, K extends QualifiedColumn<T>>(related: JoinTarget<R>, first: K, operator: JoinOperator, second: JoinColumn<R, QualifiedType<T, K>>): JoinableQueryBuilder<JoinedTables<T, Nullable<R>>, S, O>;
  leftJoin<K extends keyof S, L extends ColumnNames<T>>(table: K, leftColumn: L, rightColumn: CompatibleColumnNames<S[K], ColumnType<T, L>>): JoinableQueryBuilder<JoinedTables<T, Nullable<S[K]>>, S, O>;
  leftJoin(related: JoinTarget<object> | PropertyKey, first: string, ...rest: string[]): unknown {
    if (typeof related === 'string') return this.joinSchemaKey('LEFT JOIN', related, first, rest[0]!);

    return this.joinModel('LEFT JOIN', related as JoinTarget<object>, first, rest);
  }

  /** RIGHT JOIN: every related row, with the columns so far or null. */
  rightJoin<R extends object, K extends QualifiedColumn<T>>(related: JoinTarget<R>, first: K, second: JoinColumn<R, QualifiedType<T, K>>): JoinableQueryBuilder<JoinedTables<Nullable<T>, R>, S, O>;
  rightJoin<R extends object, K extends QualifiedColumn<T>>(related: JoinTarget<R>, first: K, operator: JoinOperator, second: JoinColumn<R, QualifiedType<T, K>>): JoinableQueryBuilder<JoinedTables<Nullable<T>, R>, S, O>;
  rightJoin(related: JoinTarget<object>, first: string, ...rest: string[]): unknown {
    return this.joinModel('RIGHT JOIN', related, first, rest);
  }

  /** CROSS JOIN: every row so far with every related row. */
  crossJoin<R extends object>(related: JoinTarget<R>): JoinableQueryBuilder<JoinedTables<T, R>, S, O> {
    this.addJoin('CROSS JOIN', this.joinedTable(related));

    return this as unknown as JoinableQueryBuilder<JoinedTables<T, R>, S, O>;
  }

  // ---------------------------------------------------------------------------
  // Joins by schema key (kept from earlier versions)
  // ---------------------------------------------------------------------------

  // Inner join with type safety
  // Returns a new builder that knows about both tables
  innerJoin<K extends keyof S, L extends ColumnNames<T>>(
    table: K,
    leftColumn: L,
    rightColumn: CompatibleColumnNames<S[K], ColumnType<T, L>>
  ): JoinableQueryBuilder<JoinedTables<T, S[K]>, S, O> {
    this.joinSchemaKey('INNER JOIN', String(table), leftColumn, String(rightColumn));

    // Cast to the new type that includes both tables
    return this as unknown as JoinableQueryBuilder<JoinedTables<T, S[K]>, S, O>;
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  // a schema key names the table without its s: 'user' -> users
  private joinSchemaKey(kind: string, table: string, leftColumn: string, rightColumn: string): this {
    const joined = `${this.camelToSnakeCase(table)}s`;
    this.addJoin(kind, joined, `${this.tableName}.${this.camelToSnakeCase(leftColumn)} = ${joined}.${this.camelToSnakeCase(rightColumn)}`);

    return this;
  }

  private joinModel(kind: string, related: JoinTarget<object>, first: string, rest: string[]): this {
    // join(model, first, second) means join(model, first, '=', second), as in Eloquent
    const [operator, second] = rest.length === 1 ? ['=', rest[0]!] : [rest[0]!, rest[1]!];
    const joined = this.joinedTable(related);

    this.addJoin(kind, joined, `${this.qualify(first, this.tableName)} ${operator} ${this.qualify(second, joined)}`);

    return this;
  }

  private joinedTable(related: JoinTarget<object>): string {
    const model = (typeof related === 'function' ? new related() : related) as unknown as { tableName: string };

    return this.camelToSnakeCase(model.tableName);
  }

  // a bare column belongs to `table`: userId -> orders.user_id
  private qualify(column: string, table: string): string {
    const snake = this.camelToSnakeCase(column);

    return snake.includes('.') ? snake : `${table}.${snake}`;
  }

  private addJoin(kind: string, table: string, on?: string): void {
    this.joinParts.push({ kind, table, on });
    this.joins.push(on ? `${kind} ${table} ON ${on}` : `${kind} ${table}`);
  }

  // ---------------------------------------------------------------------------
  // Writes through the joins
  // ---------------------------------------------------------------------------

  /**
   * UPDATE the rows of the queried table that match the joins and where()s,
   * as Eloquent's `join(...)->where(...)->update([...])`.
   * PostgreSQL writes it as UPDATE ... FROM, so only join() and crossJoin() can be used.
   *
   *   await orderTable.join(userTable, 'userId', 'id')
   *     .where('users.role', 'vip')
   *     .update({ status: 'priority', email: column('users.email') });
   *   // UPDATE orders SET status = $2, email = users.email, updated_at = NOW()
   *   //   FROM users WHERE orders.user_id = users.id AND users.role = $1 RETURNING orders.*
   *
   * Returns the updated rows of the queried table.
   */
  async update(values: JoinUpdate<O, T>): Promise<O[]> {
    const query = this.buildUpdate(values as Record<string, unknown>);
    const rows = await this.execute<O>(query);

    return this.camelizeKeys(rows) as O[];
  }

  /** The SQL and parameters update() runs. */
  buildUpdate(values: Record<string, unknown>): BuiltQuery {
    const outer = this.joinParts.find(join => join.kind !== 'INNER JOIN' && join.kind !== 'CROSS JOIN');
    if (outer) {
      throw new Error(`LakesORM: update() cannot go through a ${outer.kind} (${outer.table}); PostgreSQL updates through join() and crossJoin() only`);
    }

    const params = [...this.whereValues()];
    const plain: Record<string, unknown> = {};
    const sets: string[] = [];

    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) continue;
      if (value instanceof ColumnRef) {
        sets.push(`${this.camelToSnakeCase(key)} = ${this.qualify(value.name, this.tableName)}`);
      } else {
        plain[key] = value;
      }
    }

    // encrypted columns and ids are encrypted as in any other write
    for (const [column, value] of Object.entries(this.convertKeysToSnakeCase(plain))) {
      params.push(value);
      sets.push(`${column} = $${params.length}`);
    }

    if (sets.length === 0) {
      throw new Error("LakesORM: update() needs at least one column to set");
    }
    if (!('updatedAt' in values)) sets.push('updated_at = NOW()');

    const conditions = [
      ...this.joinParts.flatMap(join => join.on ? [join.on] : []),
      ...[this.whereConditionsSql()].filter(Boolean),
    ];

    let sql = `UPDATE ${this.tableName} SET ${sets.join(', ')}`;
    if (this.joinParts.length > 0) sql += ` FROM ${this.joinParts.map(join => join.table).join(', ')}`;
    if (conditions.length > 0) sql += ` WHERE ${conditions.join(' AND ')}`;

    return { sql: `${sql} RETURNING ${this.tableName}.*`, params };
  }
}
