// joins.ts
import type { DatabaseSchema } from "../interfaces/schema";
import type { ColumnNames, ColumnType, CompatibleColumnNames, JoinedTables, Nullable, QualifiedColumn, QualifiedType } from "../types/type-db";
import { QueryBuilder } from "./query-builder";

/** The operators a join condition can use. */
export type JoinOperator = '=' | '!=' | '<' | '>' | '<=' | '>=';

/** A model to join: an instance, or its class. Matched on fromQuery() so its row type R is inferred. */
type JoinableModel<R extends object> = { fromQuery(): QueryBuilder<R> };
export type JoinTarget<R extends object> = JoinableModel<R> | (new () => JoinableModel<R>);

/** A column of R, bare or table-prefixed, whose type matches V: what the other side of `ON` may be. */
export type JoinColumn<R, V> = CompatibleColumnNames<R, V> | `${string}.${CompatibleColumnNames<R, V>}`;


// Extended query builder with join support
export class JoinableQueryBuilder<T extends object, S extends object = DatabaseSchema>
  extends QueryBuilder<T, S> {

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
  join<R extends object, K extends QualifiedColumn<T>>(related: JoinTarget<R>, first: K, second: JoinColumn<R, QualifiedType<T, K>>): JoinableQueryBuilder<JoinedTables<T, R>, S>;
  join<R extends object, K extends QualifiedColumn<T>>(related: JoinTarget<R>, first: K, operator: JoinOperator, second: JoinColumn<R, QualifiedType<T, K>>): JoinableQueryBuilder<JoinedTables<T, R>, S>;
  join(related: JoinTarget<object>, first: string, ...rest: string[]): unknown {
    return this.joinModel('INNER JOIN', related, first, rest);
  }

  /**
   * LEFT JOIN: every row so far, with the related columns or null.
   * Also takes a schema key, as before: leftJoin('user', 'userId', 'id').
   */
  leftJoin<R extends object, K extends QualifiedColumn<T>>(related: JoinTarget<R>, first: K, second: JoinColumn<R, QualifiedType<T, K>>): JoinableQueryBuilder<JoinedTables<T, Nullable<R>>, S>;
  leftJoin<R extends object, K extends QualifiedColumn<T>>(related: JoinTarget<R>, first: K, operator: JoinOperator, second: JoinColumn<R, QualifiedType<T, K>>): JoinableQueryBuilder<JoinedTables<T, Nullable<R>>, S>;
  leftJoin<K extends keyof S, L extends ColumnNames<T>>(table: K, leftColumn: L, rightColumn: CompatibleColumnNames<S[K], ColumnType<T, L>>): JoinableQueryBuilder<JoinedTables<T, Nullable<S[K]>>, S>;
  leftJoin(related: JoinTarget<object> | PropertyKey, first: string, ...rest: string[]): unknown {
    if (typeof related === 'string') return this.joinSchemaKey('LEFT JOIN', related, first, rest[0]!);

    return this.joinModel('LEFT JOIN', related as JoinTarget<object>, first, rest);
  }

  /** RIGHT JOIN: every related row, with the columns so far or null. */
  rightJoin<R extends object, K extends QualifiedColumn<T>>(related: JoinTarget<R>, first: K, second: JoinColumn<R, QualifiedType<T, K>>): JoinableQueryBuilder<JoinedTables<Nullable<T>, R>, S>;
  rightJoin<R extends object, K extends QualifiedColumn<T>>(related: JoinTarget<R>, first: K, operator: JoinOperator, second: JoinColumn<R, QualifiedType<T, K>>): JoinableQueryBuilder<JoinedTables<Nullable<T>, R>, S>;
  rightJoin(related: JoinTarget<object>, first: string, ...rest: string[]): unknown {
    return this.joinModel('RIGHT JOIN', related, first, rest);
  }

  /** CROSS JOIN: every row so far with every related row. */
  crossJoin<R extends object>(related: JoinTarget<R>): JoinableQueryBuilder<JoinedTables<T, R>, S> {
    this.addJoin(`CROSS JOIN ${this.joinedTable(related)}`);

    return this as unknown as JoinableQueryBuilder<JoinedTables<T, R>, S>;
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
  ): JoinableQueryBuilder<JoinedTables<T, S[K]>, S> {
    this.joinSchemaKey('INNER JOIN', String(table), leftColumn, String(rightColumn));

    // Cast to the new type that includes both tables
    return this as unknown as JoinableQueryBuilder<JoinedTables<T, S[K]>, S>;
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  // a schema key names the table without its s: 'user' -> users
  private joinSchemaKey(kind: string, table: string, leftColumn: string, rightColumn: string): this {
    const joined = `${this.camelToSnakeCase(table)}s`;
    this.addJoin(`${kind} ${joined} ON ${this.tableName}.${this.camelToSnakeCase(leftColumn)} = ${joined}.${this.camelToSnakeCase(rightColumn)}`);

    return this;
  }

  private joinModel(kind: string, related: JoinTarget<object>, first: string, rest: string[]): this {
    // join(model, first, second) means join(model, first, '=', second), as in Eloquent
    const [operator, second] = rest.length === 1 ? ['=', rest[0]!] : [rest[0]!, rest[1]!];
    const joined = this.joinedTable(related);

    this.addJoin(`${kind} ${joined} ON ${this.qualify(first, this.tableName)} ${operator} ${this.qualify(second, joined)}`);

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

  private addJoin(sql: string): void {
    this.joins.push(sql);
  }
}
