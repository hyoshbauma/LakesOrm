// query-joins.ts
// JoinableQueryBuilder: a SELECT with INNER / LEFT / RIGHT / CROSS JOINs, typed with the columns of
// every joined table, and update() / delete() written through the joins.
import type { DatabaseSchema } from "../interfaces/schema";
import type { ColumnNames, ColumnType, CompatibleColumnNames, JoinedTables, Nullable, QualifiedColumn, QualifiedType } from "../types/type-db";
import { QueryBuilder } from "./query-builder";
import type { UpdateValues } from "../types/type-db";
import { LakesError } from "../tools/lakes-error";
import { naming } from "../hydrator/lakes-naming";
import { hiddenOf } from "../hydrator/hidden-columns";

/** The operators a join condition can use. */
export type JoinOperator = '=' | '!=' | '<' | '>' | '<=' | '>=';

/** A model to join: an instance, or its class. Matched on selectQuery() so its row type R is inferred. */
type JoinableModel<R extends object> = { selectQuery(): QueryBuilder<R> };
/** What join() takes: a model instance, or a model class (made with `new`). */
export type JoinTarget<R extends object> = JoinableModel<R> | (new () => JoinableModel<R>);

/** A column of R, bare or table-prefixed, whose type matches V: what the other side of `ON` may be. */
export type JoinColumn<R, V> = CompatibleColumnNames<R, V> | `${string}.${CompatibleColumnNames<R, V>}`;

/**
 * What update() on a join may write: a writable column of the updated table O,
 * set to a value of its type or to a column of the query with that type,
 * `column('users.credit')`.
 */
export type JoinUpdate<O, J> = UpdateValues<O, J>;


/**
 * A QueryBuilder that can join other tables. T is the row type so far (every joined table's columns,
 * as `table.column` too), S the schema whose keys innerJoin()/leftJoin() take, O the row type of the
 * table itself, which update() writes.
 */
export class JoinableQueryBuilder<T extends object, S extends object = DatabaseSchema, O extends object = T>
  extends QueryBuilder<T, O> {

  // the joins as parts, so update() can turn them into FROM + WHERE
  private joinParts: { kind: string; table: string; on?: string }[] = [];

  // ---------------------------------------------------------------------------
  // Joins on a model: join(model, first, operator?, second)
  // ---------------------------------------------------------------------------

  /**
   * INNER JOIN: the rows that match on both sides.
   * `first` is a column of the rows so far, `second` a column of `related`;
   * bare names get their table in front. Without an operator it is `=`.
   *
   *   orderTable.join(userTable, 'orders.userId', '=', 'users.id')
   *   orderTable.join(userTable, 'userId', 'id')
   */
  join<R extends object, K extends QualifiedColumn<T>>(related: JoinTarget<R>, first: K, second: JoinColumn<R, QualifiedType<T, K>>): JoinableQueryBuilder<JoinedTables<T, R>, S, O>;
  join<R extends object, K extends QualifiedColumn<T>>(related: JoinTarget<R>, first: K, operator: JoinOperator, second: JoinColumn<R, QualifiedType<T, K>>): JoinableQueryBuilder<JoinedTables<T, R>, S, O>;
  join(related: JoinTarget<any>, first: string, ...rest: string[]): unknown {
    return this.joinModel('INNER JOIN', related, first, rest);
  }

  /**
   * LEFT JOIN: every row so far, with the related columns or null.
   * Also takes a schema key, as before: leftJoin('user', 'userId', 'id').
   */
  leftJoin<R extends object, K extends QualifiedColumn<T>>(related: JoinTarget<R>, first: K, second: JoinColumn<R, QualifiedType<T, K>>): JoinableQueryBuilder<JoinedTables<T, Nullable<R>>, S, O>;
  leftJoin<R extends object, K extends QualifiedColumn<T>>(related: JoinTarget<R>, first: K, operator: JoinOperator, second: JoinColumn<R, QualifiedType<T, K>>): JoinableQueryBuilder<JoinedTables<T, Nullable<R>>, S, O>;
  leftJoin<K extends keyof S, L extends ColumnNames<T>>(table: K, leftColumn: L, rightColumn: CompatibleColumnNames<S[K], ColumnType<T, L>>): JoinableQueryBuilder<JoinedTables<T, Nullable<S[K]>>, S, O>;
  leftJoin(related: JoinTarget<any> | PropertyKey, first: string, ...rest: string[]): unknown {
    if (typeof related === 'string') return this.joinSchemaKey('LEFT JOIN', related, first, rest[0]!);

    return this.joinModel('LEFT JOIN', related as JoinTarget<any>, first, rest);
  }

  /** RIGHT JOIN: every related row, with the columns so far or null. */
  rightJoin<R extends object, K extends QualifiedColumn<T>>(related: JoinTarget<R>, first: K, second: JoinColumn<R, QualifiedType<T, K>>): JoinableQueryBuilder<JoinedTables<Nullable<T>, R>, S, O>;
  rightJoin<R extends object, K extends QualifiedColumn<T>>(related: JoinTarget<R>, first: K, operator: JoinOperator, second: JoinColumn<R, QualifiedType<T, K>>): JoinableQueryBuilder<JoinedTables<Nullable<T>, R>, S, O>;
  rightJoin(related: JoinTarget<any>, first: string, ...rest: string[]): unknown {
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

  /**
   * INNER JOIN by schema key: innerJoin('user', 'userId', 'id') joins users ON orders.user_id = users.id.
   * The key names the table without its s; the right column must have the left column's type.
   */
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

  // a schema key names the table in the singular: 'user' -> users, 'orderItem' -> order_items, 'category' -> categories
  private joinSchemaKey(kind: string, table: string, leftColumn: string, rightColumn: string): this {
    const joined = naming.toTableName(this.hydrator.sqlName(table, 'table'));
    // no model here: the hidden columns of the table's model classes made so far
    this.joinedHidden.set(joined, hiddenOf(joined).map((column) => this.hydrator.camelToSnakeCase(column)));
    this.addJoin(kind, joined, `${this.tableName}.${this.hydrator.sqlName(leftColumn)} = ${joined}.${this.hydrator.sqlName(rightColumn)}`);

    return this;
  }

  // a join on a model: `first` and `second` are qualified with their tables, the operator is checked
  private joinModel(kind: string, related: JoinTarget<any>, first: string, rest: string[]): this {
    // join(model, first, second) means join(model, first, '=', second)
    const [requested, second] = rest.length === 1 ? ['=', rest[0]!] : [rest[0]!, rest[1]!];
    const operator = this.dialect.operator(this.hydrator.sqlOperator(requested));
    const joined = this.joinedTable(related);

    this.addJoin(kind, joined, `${this.qualify(first, this.tableName)} ${operator} ${this.qualify(second, joined)}`);

    return this;
  }

  // the SQL name of the joined model's table (a class is instantiated to read it)
  private joinedTable(related: JoinTarget<any>): string {
    const model = (typeof related === 'function' ? new related() : related) as unknown as { tableName: string; hidden?: string[] };
    const table = this.hydrator.sqlName(model.tableName, 'table');

    // the joined model's hidden columns stay out of the rows too
    this.joinedHidden.set(table, (model.hidden ?? []).map((column) => this.hydrator.camelToSnakeCase(column)));

    return table;
  }

  // keeps the join as SQL for the SELECT and as parts for writeJoins()
  private addJoin(kind: string, table: string, on?: string): void {
    this.joinParts.push({ kind, table, on });
    this.joins.push(on ? `${kind} ${table} ON ${on}` : `${kind} ${table}`);
  }

  // ---------------------------------------------------------------------------
  // Writes through the joins
  // ---------------------------------------------------------------------------

  // PostgreSQL writes through joins as UPDATE ... FROM / DELETE ... USING: inner and cross joins only
  protected override writeJoins(statement: 'update' | 'delete'): { tables: string[]; conditions: string[] } {
    const outer = this.joinParts.find(join => join.kind !== 'INNER JOIN' && join.kind !== 'CROSS JOIN');
    if (outer) {
      throw new LakesError(`LakesORM: ${statement}() cannot go through a ${outer.kind} (${outer.table}); PostgreSQL ${statement}s through join() and crossJoin() only`);
    }

    return {
      tables: this.joinParts.map(join => join.table),
      conditions: this.joinParts.flatMap(join => join.on ? [join.on] : []),
    };
  }

}
