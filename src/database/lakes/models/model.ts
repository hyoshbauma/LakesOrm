import { CreateBuilder, DeleteQueryBuilder, InsertBuilder, InsertUsingBuilder, UpdateBuilder, UpsertQueryBuilder } from "../builder/query-mutations";
import type { LockOptions } from "../interfaces/lock";
import type { SelectSource } from "../interfaces/structure";
import { QueryBuilder } from "../builder/query-builder";
import type { AnySchema, UpdateValues } from "../types/type-db";
import { registerHidden } from "../hydrator/hidden-columns";
import { JoinableQueryBuilder, type JoinColumn, type JoinOperator, type JoinTarget } from "../builder/query-joins";
import { QueryWithBuilder } from "../builder/query-relationship";
import { AlterTableBuilder, CreateTableBuilder, DeleteTableBuilder } from "../builder/query-schema";
import type { Relation, RelationOf } from "../interfaces/belongto";
import type { DatabaseSchema } from "../interfaces/schema";
import type { Aliased, ColumnNames, ColumnType, SelectAliases, SelectColumn, JoinedTables, JSONValue, Nullable, QualifiedColumn, QualifiedType, Selected, SelectedTypes, ValueOperator, Writable, WritableKeys } from "../types/type-db";
import { LakesError } from "../tools/lakes-error";
import type { Paginated } from '../interfaces/model';
/** A primary key value. */
export type ModelKey = string | number;

// the writable columns of a row type, exported for the projects' own types
export type { WritableKeys, Writable };

/**
 * The rest of a T once `A` is known: what firstOrCreate() / updateOrCreate()
 * need besides the attributes they search on, so a created row is a whole T.
 * Optional when `A` already holds every required attribute.
 */
export type RestOf<T, A, Without extends PropertyKey = never> =
  {} extends Omit<T, keyof A | Without> ? [values?: Omit<T, keyof A | Without>] : [values: Omit<T, keyof A | Without>];

/** The readonly columns of T. */
export type ReadonlyKeys<T> = Exclude<keyof T, WritableKeys<T>>;

/**
 * A related model: an instance, or its class (`OrderTable`).
 * Matched on selectQuery() alone, so the row type R is inferred without walking
 * the whole model.
 */
type ModelLike<R extends object> = { selectQuery(): QueryBuilder<R> };
/** What hasMany(), hasOne() and belongsTo() take: the related model, or its class. */
export type RelatedModel<R extends object> = ModelLike<R> | (new () => ModelLike<R>);


/**
 * Base class of every table model.
 *
 * A model names its table, its primary key, which columns are encrypted and
 * the interface T lists its attributes. It hands out query builders already configured
 * for it. Models are singletons, so every call goes through the one instance:
 * `userTable.find(1)`.
 */
export abstract class BaseModel<T extends object = DatabaseSchema> {

  // the table's SQL name (users, order_items)
  protected tableName: string;
  // the primary key column
  protected primaryKey: ColumnNames<T> = 'id' as ColumnNames<T>;
  // columns to encrypt
  protected encryptedColumns: ColumnNames<T>[] = [];
  // columns left out of every row a query returns (selects, joins, relations, rows of writes); makeVisible() brings them back
  protected hidden: ColumnNames<T>[] = [];
  // id columns to store encrypted: the id, and foreign keys that point at an encrypted id
  protected encryptedIds: ColumnNames<T>[] = [];
  // whether updates set updated_at = NOW()
  protected timestamps: boolean = true;

  /** @param register false for a table without a model class (DB.table()), made on every call */
  constructor(tableName: string, register: boolean = true) {
    this.tableName = tableName;
    // joins by table name find the hidden columns here; read when a query runs, after the subclass set them
    if (register) registerHidden(tableName.toLowerCase(), this.constructor, () => this.hidden);
  }

  // ---------------------------------------------------------------------------
  // Schema builders (used in migrations)
  // ---------------------------------------------------------------------------

  /**
   * CREATE TABLE. Give the project's DatabaseSchema (src/database/lakes/interfaces/schema.ts) to check
   * the tables of foreign keys: `createTable<DatabaseSchema>()`.
   */
  createTable<S extends object = AnySchema>(): CreateTableBuilder<T, S> {
    return new CreateTableBuilder<T, S>(this.tableName);
  }

  /** ALTER TABLE; `alterTable<DatabaseSchema>()` checks the tables of foreign keys, as createTable() does */
  alterTable<S extends object = AnySchema>(): AlterTableBuilder<T, S> {
    return new AlterTableBuilder<T, S>(this.tableName);
  }

  /** DROP TABLE */
  dropTable(): DeleteTableBuilder {
    return new DeleteTableBuilder(this.tableName);
  }

  // ---------------------------------------------------------------------------
  // Query builders
  // ---------------------------------------------------------------------------

  /** INSERT one row */
  createQuery(): CreateBuilder<T> {
    return new CreateBuilder<T>(this.tableName, this.encryptedColumns).withEncryptedIds(this.encryptedIds).withHidden(this.hidden);
  }

  /** SELECT from the table */
  selectQuery(): QueryBuilder<T> {
    return new QueryBuilder<T>(this.tableName, this.encryptedColumns).withEncryptedIds(this.encryptedIds).withHidden(this.hidden).withTimestamps(this.timestamps);
  }

  /** SELECT from the table, with related tables loaded through `withOnly(...)` */
  selectWithQuery(): QueryWithBuilder<T> {
    return new QueryWithBuilder<T>(this.tableName, this.encryptedColumns).withEncryptedIds(this.encryptedIds).withHidden(this.hidden);
  }


  /**
   * SELECT with INNER / LEFT JOINs. Pass your project's DatabaseSchema
   * (src/database/lakes/interfaces/schema.ts) so the joined tables are typed:
   * `orderTable.selectJoinQuery<DatabaseSchema>().innerJoin('user', 'userId', 'id')`.
   */
  selectJoinQuery<S extends object = DatabaseSchema>(): JoinableQueryBuilder<T, S> {
    return new JoinableQueryBuilder<T, S>(this.tableName, this.encryptedColumns).withEncryptedIds(this.encryptedIds).withHidden(this.hidden).withTimestamps(this.timestamps);
  }

  /** INSERT several rows */
  insertQuery(): InsertBuilder<T> {
    return new InsertBuilder<T>(this.tableName, this.encryptedColumns).withEncryptedIds(this.encryptedIds).withHidden(this.hidden);
  }

  /** UPDATE rows */
  updateQuery(): UpdateBuilder<T> {
    return new UpdateBuilder<T>(this.tableName, this.encryptedColumns).withEncryptedIds(this.encryptedIds).withHidden(this.hidden).withTimestamps(this.timestamps);
  }

  /** INSERT ... ON CONFLICT DO UPDATE */
  upsertQuery(): UpsertQueryBuilder<T> {
    return new UpsertQueryBuilder<T>(this.tableName, this.encryptedColumns).withEncryptedIds(this.encryptedIds).withHidden(this.hidden).withTimestamps(this.timestamps);
  }

  /** DELETE rows */
  deleteQuery(): DeleteQueryBuilder<T> {
    return new DeleteQueryBuilder<T>(this.tableName, this.encryptedColumns).withEncryptedIds(this.encryptedIds).withHidden(this.hidden);
  }

  /** INSERT ... SELECT, what insertUsing() runs */
  insertUsingQuery(): InsertUsingBuilder<T> {
    return new InsertUsingBuilder<T>(this.tableName, this.encryptedColumns).withEncryptedIds(this.encryptedIds).withHidden(this.hidden);
  }

  // ---------------------------------------------------------------------------
  // Starting a query
  // ---------------------------------------------------------------------------

  /** A new query on the table: `userTable.query()`. */
  query(): QueryBuilder<T> {
    return this.selectQuery();
  }

  /** `userTable.select('id', 'name')` */
  select<const K extends SelectColumn<T>[]>(...columns: K): QueryBuilder<T> & Selected<SelectedTypes<T, K>> & Aliased<SelectAliases<T, K>> {
    return this.query().select(...columns);
  }

  /** `userTable.where('status', 'active')` or `userTable.where('age', '>', 18)` */
  where<K extends ColumnNames<T>>(column: K, value: ColumnType<T, K>): QueryBuilder<T>;
  where<K extends ColumnNames<T>>(column: K, operator: ValueOperator, value: ColumnType<T, K>): QueryBuilder<T>;
  where(...args: unknown[]): QueryBuilder<T> {
    const builder = this.query();
    return (builder.where as Function).apply(builder, args);
  }

  /** `userTable.whereIn('id', [1, 2, 3])` */
  whereIn<K extends ColumnNames<T>>(column: K, values: ColumnType<T, K>[]): QueryBuilder<T> {
    return this.query().whereIn(column, values as never[]);
  }

  /** `userTable.whereNull('deletedAt')` */
  whereNull<K extends ColumnNames<T>>(column: K): QueryBuilder<T> {
    return this.query().whereNull(column);
  }

  /** `userTable.whereNotNull('emailVerifiedAt')` */
  whereNotNull<K extends ColumnNames<T>>(column: K): QueryBuilder<T> {
    return this.query().whereNotNull(column);
  }

  /**
   * Rows whose JSON column contains this JSON value (`@>`):
   * `userTable.whereJsonContains('settings', { theme: 'dark' })`
   * gives `WHERE settings @> $1::jsonb`. The column must be `jsonb`.
   */
  whereJsonContains<K extends ColumnNames<T>>(column: K, value: JSONValue): QueryBuilder<T> {
    return this.query().whereJsonContains(column, value);
  }

  /**
   * Rows where a key of a JSON column, followed through `path`, equals `value`:
   * `userTable.whereJsonEquals('settings', ['notifications', 'email'], 'weekly')`
   * gives `WHERE settings -> $1::text ->> $2::text = $3`. The keys are
   * parameters, never SQL; the last key's value is compared as text.
   */
  whereJsonEquals<K extends ColumnNames<T>>(column: K, path: string[], value: JSONValue): QueryBuilder<T> {
    return this.query().whereJsonEquals(column, path, value);
  }

  /** `userTable.orderBy('name')` */
  orderBy<K extends ColumnNames<T>>(column: K, direction: 'ASC' | 'DESC' = 'ASC'): QueryBuilder<T> {
    return this.query().orderBy(column, direction);
  }

  /** `userTable.latest()`: newest first, on createdAt unless another column is given. */
  latest<K extends ColumnNames<T>>(column?: K): QueryBuilder<T> {
    return this.query().latest(column);
  }

  /** `userTable.oldest()`: oldest first, on createdAt unless another column is given. */
  oldest<K extends ColumnNames<T>>(column?: K): QueryBuilder<T> {
    return this.query().oldest(column);
  }

  /**
   * `stockTable.lockForUpdate().where('sku', sku).first()`: the rows read stay locked (FOR UPDATE) until the
   * transaction ends; only inside a transaction. See QueryBuilder.lockForUpdate().
   */
  lockForUpdate(options: LockOptions = {}): QueryBuilder<T> {
    return this.query().lockForUpdate(options);
  }

  /** `orderTable.sharedLock().where('id', id).first()`: the rows read can't change (FOR SHARE) until the transaction ends. */
  sharedLock(options: LockOptions = {}): QueryBuilder<T> {
    return this.query().sharedLock(options);
  }

  /**
   * Eager load relations, given by a model's relationship method. The relation
   * can come from either side of the link:
   *
   *   userTable.with(orderTable.user())     // each user gets `orders`: the orders that belong to them
   *   userTable.with(userTable.orders())    // the same, from the user's side
   *   orderTable.with(userTable.orders())   // each order gets `user`
   *
   * One related row is attached under the related model's name (`user`),
   * several under its table name (`orders`).
   */
  with(...relations: RelationOf<T>[]): QueryWithBuilder<T> {
    const builder = this.selectWithQuery();

    for (const relation of relations) {
      builder.withOnly(this.loadable(relation));
    }

    return builder;
  }

  /**
   * INNER JOIN another model's table: `orderTable.join(userTable, 'orders.userId', '=', 'users.id')`
   * gives `INNER JOIN users ON orders.user_id = users.id`. `first` is a column of this
   * table, `second` one of the joined table; bare names get their table in front, and the
   * operator defaults to `=`: `orderTable.join(userTable, 'userId', 'id')`.
   */
  join<R extends object, K extends QualifiedColumn<T>>(related: JoinTarget<R>, first: K, second: JoinColumn<R, QualifiedType<T, K>>): JoinableQueryBuilder<JoinedTables<T, R>, DatabaseSchema, T>;
  join<R extends object, K extends QualifiedColumn<T>>(related: JoinTarget<R>, first: K, operator: JoinOperator, second: JoinColumn<R, QualifiedType<T, K>>): JoinableQueryBuilder<JoinedTables<T, R>, DatabaseSchema, T>;
  join(...args: unknown[]): unknown {
    const builder = this.selectJoinQuery();
    return (builder.join as Function).apply(builder, args);
  }

  /** LEFT JOIN: every row of this table, with the joined columns or null. See join(). */
  leftJoin<R extends object, K extends QualifiedColumn<T>>(related: JoinTarget<R>, first: K, second: JoinColumn<R, QualifiedType<T, K>>): JoinableQueryBuilder<JoinedTables<T, Nullable<R>>, DatabaseSchema, T>;
  leftJoin<R extends object, K extends QualifiedColumn<T>>(related: JoinTarget<R>, first: K, operator: JoinOperator, second: JoinColumn<R, QualifiedType<T, K>>): JoinableQueryBuilder<JoinedTables<T, Nullable<R>>, DatabaseSchema, T>;
  leftJoin(...args: unknown[]): unknown {
    const builder = this.selectJoinQuery();
    return (builder.leftJoin as Function).apply(builder, args);
  }

  /** RIGHT JOIN: every row of the joined table, with this table's columns or null. See join(). */
  rightJoin<R extends object, K extends QualifiedColumn<T>>(related: JoinTarget<R>, first: K, second: JoinColumn<R, QualifiedType<T, K>>): JoinableQueryBuilder<JoinedTables<Nullable<T>, R>, DatabaseSchema, T>;
  rightJoin<R extends object, K extends QualifiedColumn<T>>(related: JoinTarget<R>, first: K, operator: JoinOperator, second: JoinColumn<R, QualifiedType<T, K>>): JoinableQueryBuilder<JoinedTables<Nullable<T>, R>, DatabaseSchema, T>;
  rightJoin(...args: unknown[]): unknown {
    const builder = this.selectJoinQuery();
    return (builder.rightJoin as Function).apply(builder, args);
  }

  /** CROSS JOIN: every row of this table with every row of the joined one. */
  crossJoin<R extends object>(related: JoinTarget<R>): JoinableQueryBuilder<JoinedTables<T, R>, DatabaseSchema, T> {
    return this.selectJoinQuery().crossJoin(related);
  }

  /** Eager load one relation: `orderTable.withOnly(userTable.orders())`. See with(). */
  withOnly(relation: RelationOf<T>): QueryWithBuilder<T> {
    return this.with(relation);
  }

  // ---------------------------------------------------------------------------
  // Retrieving rows
  // ---------------------------------------------------------------------------

  /** Every row: `userTable.all()`. Selects every column when `columns` is empty. */
  async all(columns: ColumnNames<T>[] = []): Promise<T[]> {
    return await this.query()
      .select(...columns)
      .execute();
  }

  /** The row with this primary key, or null: `userTable.find(1)`. For another column, use firstWhere(column, value). */
  async find(id: ModelKey, columns: ColumnNames<T>[] = []): Promise<T | null> {
    return await this.query().select(...columns).where(this.primaryKey, '=', id as never).first();
  }

  /** The row with this primary key, or an error when there is none: `userTable.findOrFail(1)`. */
  async findOrFail(id: ModelKey, columns: ColumnNames<T>[] = []): Promise<T> {
    const row = await this.find(id, columns);

    if (row == null) {
      throw new LakesError(`No query results for table [${this.tableName}] ${id}`);
    }

    return row;
  }

  /** The rows with these primary keys: `userTable.findMany([1, 2])`. */
  async findMany(ids: ModelKey[], columns: ColumnNames<T>[] = []): Promise<T[]> {
    if (ids.length === 0) return [];

    return await this.query().select(...columns).whereIn(this.primaryKey, ids as never[]).execute();
  }

  /** The first row, or null: `userTable.first()`. */
  async first(columns: ColumnNames<T>[] = []): Promise<T | null> {
    return await this.query().select(...columns).first();
  }

  /** The first row where `column` matches, or null: `userTable.firstWhere('email', email)`. */
  async firstWhere<K extends ColumnNames<T>>(column: K, value: ColumnType<T, K>): Promise<T | null>;
  async firstWhere<K extends ColumnNames<T>>(column: K, operator: ValueOperator, value: ColumnType<T, K>): Promise<T | null>;
  async firstWhere(...args: unknown[]): Promise<T | null> {
    return await (this.where as Function).apply(this, args).first();
  }

  /** The number of rows: `userTable.count()`. */
  async count(): Promise<number> {
    return await this.query().count();
  }

  /** The values of one column: `userTable.pluck('email')`. */
  async pluck<K extends ColumnNames<T>>(column: K): Promise<T[K][]> {
    return await this.query().pluck(column) as T[K][];
  }

  /**
   * One page of rows with the total: `userTable.paginate(15)`. Pass a query to
   * paginate filtered rows: `userTable.paginate(15, 2, userTable.where('active', true))`.
   */
  async paginate(perPage: number = 15, page: number = 1, query: QueryBuilder<T> = this.query()): Promise<Paginated<T>> {
    const currentPage = Math.max(page, 1);
    const total = await query.count();
    const data = total === 0 ? [] : await query.forPage(currentPage, perPage).execute();

    return {
      data,
      total,
      perPage,
      currentPage,
      lastPage: Math.max(Math.ceil(total / perPage), 1),
    };
  }

  // ---------------------------------------------------------------------------
  // Inserting, updating and deleting
  // ---------------------------------------------------------------------------

  /**
   * Insert one row and return it: `userTable.create({ ... })`. The attributes are
   * the model's interface T: every attribute it requires must be given.
   */
  async create(attributes: T): Promise<T | null> {
    return await this.createQuery().values(attributes).execute();
  }

  /** Insert several rows and return them. */
  async insert(instances: T[]): Promise<T[]> {
    return await this.insertQuery().values(instances).execute();
  }

  /**
   * Insert the rows a query selects (INSERT INTO ... SELECT):
   * `columns` of this table take the selected columns in order. The query must
   * select() as many columns, each with the type of the column it goes into:
   * ['userId', 'total'] (number, number) takes select('id', 'credit') (number, number).
   * Readonly columns, which the database fills, can't be listed.
   * `values` sets the same constant on every row. Returns the inserted rows.
   *
   *   await orderTable.insertUsing(['userId', 'total'],
   *     userTable.select('id', 'credit').where('role', 'vip'),
   *     { status: 'pending' });
   *   // INSERT INTO orders (user_id, total, status)
   *   //   SELECT source.*, $2 FROM (SELECT id, credit FROM users WHERE role = $1) AS source RETURNING *
   */
  async insertUsing<const C extends readonly (WritableKeys<T> & string)[]>(
    columns: C,
    query: SelectSource & Selected<{ -readonly [I in keyof C]: T[C[I] & keyof T] }>,
    values: Partial<Writable<T>> = {},
  ): Promise<T[]> {
    return await this.insertUsingQuery().columns(columns).from(query).values(values).execute();
  }

  /**
   * Update the row with this primary key and return it, or null when there is
   * no such row. Takes any of the interface's attributes but the readonly ones.
   */
  async update(id: ModelKey, attributes: Partial<Writable<T>>): Promise<T | null> {
    const columns = Object.keys(attributes);

    // nothing to set: the row is unchanged
    if (columns.length === 0) return await this.find(id);

    const rows = await this.updateQuery()
      .set(attributes as UpdateValues<T, T>)
      .where(this.primaryKey, id as never)
      .execute();
    return rows[0] ?? null;
  }

  /** Delete the rows with these primary keys and return how many went: `userTable.destroy([1, 2])`. */
  async destroy(ids: ModelKey | ModelKey[]): Promise<number> {
    const list = Array.isArray(ids) ? ids : [ids];

    // never send a DELETE without a WHERE
    if (list.length === 0) return 0;

    return await this.deleteQuery().whereIn(this.primaryKey, list as never[]).execute();
  }

  /**
   * The first row matching `attributes`, or a new row made of `attributes`
   * and `values`: `userTable.firstOrCreate({ email }, { firstName })`.
   * `values` holds the attributes of T that `attributes` leaves out.
   */
  async firstOrCreate<A extends Partial<T>>(attributes: A, ...[values]: RestOf<T, A>): Promise<T | null> {
    const row = await this.matching(attributes).first();

    return row ?? await this.create({ ...attributes, ...values } as unknown as T);
  }

  /**
   * Update the first row matching `attributes` with `values`, or create a row
   * made of both: `userTable.updateOrCreate({ email }, { firstName })`.
   * `values` holds the attributes of T that `attributes` leaves out, but not
   * the readonly ones, since they also update a found row.
   * It reads, then writes; use upsert() when it must be atomic.
   */
  async updateOrCreate<A extends Partial<T>>(attributes: A, ...[values]: RestOf<T, A, ReadonlyKeys<T>>): Promise<T | null> {
    const row = await this.matching(attributes).first();

    if (row == null) return await this.create({ ...attributes, ...values } as unknown as T);

    if (values == null || Object.keys(values).length === 0) return row;

    return await this.update(row[this.primaryKey] as ModelKey, values as unknown as Partial<Writable<T>>);
  }

  /**
   * Insert several rows; on a conflict on `conflict` (which needs a unique
   * constraint), update the `doUpdateSet` columns instead. Returns the rows.
   */
  async upsert(instances: T[], conflict: ColumnNames<T>[], doUpdateSet: ColumnNames<T>[]): Promise<T[]> {
    return await this.upsertQuery()
      .values(instances)
      .conflictOn(...conflict)
      .doUpdateSet(...doUpdateSet)
      .execute();
  }

  // ---------------------------------------------------------------------------
  // Relationships
  // ---------------------------------------------------------------------------

  /**
   * This row has many rows of `related`, whose `foreignKey` holds this row's
   * `localKey` (the primary key by default):
   *
   *   orders() { return this.hasMany(OrderTable, 'userId'); }
   */
  protected hasMany<R extends object>(related: RelatedModel<R>, foreignKey: ColumnNames<R>, localKey: ColumnNames<T> = this.primaryKey): Relation<T, R> {
    return { type: 'many', targetModel: this.resolve(related), foreignKey, tableKey: localKey, sourceModel: this };
  }

  /** Like hasMany(), with one related row (or undefined) instead of a list. */
  protected hasOne<R extends object>(related: RelatedModel<R>, foreignKey: ColumnNames<R>, localKey: ColumnNames<T> = this.primaryKey): Relation<T, R> {
    return { type: 'one', targetModel: this.resolve(related), foreignKey, tableKey: localKey, sourceModel: this };
  }

  /**
   * This row belongs to one row of `related`: this row's `foreignKey` holds
   * the related row's `ownerKey` (its primary key by default):
   *
   *   user() { return this.belongsTo(UserTable, 'userId'); }
   */
  protected belongsTo<R extends object>(related: RelatedModel<R>, foreignKey: ColumnNames<T>, ownerKey?: ColumnNames<R>): Relation<T, R> {
    const target = this.resolve(related);

    return {
      type: 'one',
      targetModel: target,
      // the related table is searched on its owner key, with this row's foreign key
      foreignKey: ownerKey ?? target.primaryKey,
      tableKey: foreignKey,
      isInverse: true,
      sourceModel: this,
    };
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  /** A query for the rows whose columns equal `attributes` (null means IS NULL). */
  private matching(attributes: Partial<T>): QueryBuilder<T> {
    const builder = this.query();

    for (const [column, value] of Object.entries(attributes)) {
      if (value === null) builder.whereNull(column as ColumnNames<T>);
      else builder.where(column as ColumnNames<T>, '=', value as never);
    }

    return builder;
  }

  /**
   * The relation as this table loads it. A relation declared on this model
   * loads its target as it is; one declared on the target's side is turned
   * around, to load the model that declared it.
   */
  private loadable(relation: RelationOf<T>): Relation {
    // a relation written by hand, without the model that declared it: used as it is
    if (relation.sourceModel == null) return relation;

    const source = relation.sourceModel as BaseModel<object>;
    const target = relation.targetModel as BaseModel<object>;

    if (source.tableName === this.tableName) {
      return { ...relation, name: relation.name ?? this.relationKey(target, relation.type) };
    }

    if (target.tableName === this.tableName) {
      // hasMany / hasOne seen from the related row: it belongs to one row;
      // belongsTo seen from the owner: it has many rows
      const type = relation.isInverse ? 'many' : 'one';

      return {
        type,
        targetModel: source,
        foreignKey: relation.tableKey ?? source.primaryKey,
        tableKey: relation.foreignKey,
        sourceModel: this,
        name: this.relationKey(source, type),
      };
    }

    throw new LakesError(`LakesORM: the relation between ${source.tableName} and ${target.tableName} does not involve ${this.tableName}`);
  }

  /** Where loaded rows go: one row under the model's name (UserTable -> user), several under its table name (order_items -> orderItems). */
  private relationKey(model: BaseModel<object>, type: string): string {
    if (type === 'one') {
      const name = model.constructor.name.replace(/Table$/, '');
      if (name) return name.charAt(0).toLowerCase() + name.slice(1);
    }

    return model.tableName.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
  }

  // the model instance of a relation given as a class or an instance (a @Singleton class gives its one instance)
  private resolve<R extends object>(related: RelatedModel<R>): BaseModel<R> {
    return (typeof related === 'function' ? new related() : related) as BaseModel<R>;
  }
}
