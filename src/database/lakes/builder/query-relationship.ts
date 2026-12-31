// query-relationship.ts
// QueryWithBuilder: a SELECT of the parent rows, then one query per relation of withOnly(), whose rows
// are attached to their parents under the relation's name (eager loading, no N+1 queries).
import type { BuiltQuery, WhereCondition } from "../interfaces/structure";
import type { ColumnNames, ColumnType, JSONValue, Operator, ValueOperator } from "../types/type-db";
import { BuilderCore } from "../abstracts/builder-core";
import { belongsTo } from "../interfaces/belongto";
import { LakesError } from "../tools/lakes-error";
import type { RelatedQueryModel } from '../interfaces/belongto';
import type { LockMode, RelationLockOptions } from '../interfaces/lock';

// a row as loaded, before the relations are attached
type Row = Record<string, unknown>;

// The query of with(): the parents' SELECT and the relations to attach to them
// T is the current table type
export class QueryWithBuilder<T extends object> extends BuilderCore {
  protected tableName: string;
  private selectedColumns: string[] = [];
  private whereConditions: WhereCondition[] = [];
  private orderByColumns: { column: string; direction: 'ASC' | 'DESC' }[] = [];
  private limitValue: number | null = null;
  private offsetValue: number | null = null;
  private params: unknown[] = [];
  private conditions: string[] = [];
  private whereParams: number[] = [];
  private tablesRelations: string[] = [];
  private relationshipType: string[] = [];
  private foreignKeys: string[] = [];
  private tableKeys: string[] = [];
  private targets: RelatedQueryModel[] = [];
  // usePrimary(): these queries run on the write database (DATABASE_URL, or the writes of database-config.ts), not on a read replica
  private onPrimary = false;
  // lockForUpdate() / sharedLock(): the lock on the parent rows (and the related rows with `related`) until the transaction ends
  private rowLock: { mode: LockMode; options: RelationLockOptions } | null = null;

  // the table name is checked for SQL; the encrypted columns are kept in snake_case, as in the rows
  constructor(table: string, encryptedColumns: string[]  = []) {
    super();
    this.tableName = this.hydrator.sqlName(table, 'table');
    this.encryptedColumns = encryptedColumns.map( columnKey => this.hydrator.camelToSnakeCase(columnKey));
  }

  // Select specific columns with full type safety
  // Only allows columns that exist on the table type T
  select<K extends ColumnNames<T>>(...columns: K[]): this {
    columns.forEach((column) => this.hydrator.sqlName(column));
    this.selectedColumns.push(...columns);
    return this;
  }

  /** Put hidden columns back in the rows (and only those of this table): `makeVisible('password')`. */
  override makeVisible(...columns: ColumnNames<T>[]): this {
    return super.makeVisible(...columns);
  }

  // the parents keep the columns the relations match on until they are attached (execute() removes the hidden ones then)
  protected override hiddenInRows(): string[] {
    const keys = this.tableKeys.map((key) => this.hydrator.camelToSnakeCase(key));
    return super.hiddenInRows().filter((column) => !keys.includes(column));
  }

  // Select all columns
  selectAll(): this {
    this.selectedColumns = ['*'];
    return this;
  }

  /**
   * A relation to load with the parents: its rows come from the related model's own query and are
   * attached under the relation's name (or the related table's). Throws a LakesError for a second
   * relation under the same key.
   */
  withOnly(table: belongsTo):this{

    const tableTwoRepository = table.targetModel as RelatedQueryModel;

    // related rows are attached under the relation's name, or else the table name: a second relation under the same key would replace the first
    const key: string = table.name ?? tableTwoRepository.tableName;
    if (this.tablesRelations.includes(key)) {
      throw new LakesError(`withOnly() already loads ${key}: one relation per key`);
    }

    // push the key the related rows are attached under
    this.tablesRelations.push(key)

    // push the foreign key
    this.foreignKeys.push(table.foreignKey);

    // push the parent's column the foreign key points at (id by default)
    this.tableKeys.push(table.tableKey ?? 'id');

    // keep the related model: it loads its own rows
    this.targets.push(tableTwoRepository);
    // push the relationship type (one , one to may)
    this.relationshipType.push(table.type);

    return this;
  }

  /** WHERE on the parent rows; where('status', 'paid') means where('status', '=', 'paid'). The value is a parameter. */
  where<K extends ColumnNames<T>>(
    column: K,
    value: ColumnType<T, K>
  ): this;
  where<K extends ColumnNames<T>>(
    column: K,
    operator: ValueOperator,
    value: ColumnType<T, K>
  ): this;
  where<K extends ColumnNames<T>>(
    column: K,
    operatorOrValue: unknown,
    ...rest: unknown[]
  ): this {
    // two arguments: an equality, unless the second one is IS NULL / IS NOT NULL
    const isNullCheck = operatorOrValue === 'IS NULL' || operatorOrValue === 'IS NOT NULL';
    const requested = (rest.length === 0 && !isNullCheck ? '=' : operatorOrValue) as string;
    const value = rest.length === 0 ? (isNullCheck ? undefined : operatorOrValue) : rest[0];

    // checked: the column name and the operator go into the SQL, the value goes in params
    const condition = this.hydrator.whereCondition(column, requested, value);
    condition.operator = this.dialect.operator(condition.operator);

    // the placeholder this condition will use
    this.whereParams.push(this.params.length + 1);
    this.whereConditions.push({ column: condition.column, operator: condition.operator as Operator, value });
    if (condition.hasParam) this.params.push(condition.param);
    return this;
  }

  /** WHERE column IN (...) on the parent rows; an empty list matches no row. */
  whereIn<K extends ColumnNames<T>>(column: K, values: ColumnType<T, K>[]):this{
    // an empty list matches nothing
    if (values.length === 0) {
      this.conditions.push('FALSE');
      return this;
    }

    const params = this.hydrator.whereInParams(column, values);

    // IN ($1, $2, ...), numbered after the parameters already given
    const placeholders = params.map((_, index) => `$${this.params.length + index + 1}`);
    this.conditions.push(`${this.hydrator.sqlName(column)} IN (${placeholders.join(', ')})`);
    this.params.push(...params);

    return this;
  }

  // Where a JSON column contains a JSON value (PostgreSQL: settings @> $1::jsonb)
  whereJsonContains<K extends ColumnNames<T>>(path: K, value: JSONValue): this {
    this.params.push(JSON.stringify(value));
    this.conditions.push(this.dialect.jsonContains(this.hydrator.sqlName(path), `$${this.params.length}`));
    return this;
  }

  // Where a nested JSON property equals a text/number value (PostgreSQL: settings -> $1::text ->> $2::text = $3)
  whereJsonEquals<K extends ColumnNames<T>>(column: K, jsonPath: string[], value: JSONValue): this {
    // the key names are parameters too, never SQL
    const keys = jsonPath.map((key) => {
      this.params.push(key);
      return `$${this.params.length}`;
    });
    const accessor = this.dialect.jsonText(this.hydrator.sqlName(column), keys);

    this.params.push(value);
    this.conditions.push(`${accessor} = $${this.params.length}`);
    return this;
  }

  // Convenience method for equality comparison
  whereEquals<K extends ColumnNames<T>>(
    column: K,
    value: ColumnType<T, K>
  ): this {
    return this.where(column, '=', value);
  }

  // Add ordering with type-safe column names
  orderBy<K extends ColumnNames<T>>(
    column: K,
    direction: 'ASC' | 'DESC' = 'ASC'
  ): this {
    this.orderByColumns.push({ column: this.hydrator.sqlName(column), direction: this.hydrator.sqlDirection(direction) });
    return this;
  }

  // Limit results
  limit(count: number): this {
    this.limitValue = this.hydrator.sqlCount(count, 'limit');
    return this;
  }

  // Offset for pagination
  offset(count: number): this {
    this.offsetValue = this.hydrator.sqlCount(count, 'offset');
    return this;
  }

  // The parents' SELECT, as a list of one query: the relations' queries depend on the parent rows,
  // so execute() builds them
  build(): BuiltQuery[] {
    const parts: string[] = [];

    // SELECT clause
    const columns = this.selectedColumns.length > 0
      ? this.selectedColumns.map((column) => this.hydrator.sqlName(column)).join(', ')
      : '*';

    parts.push(`SELECT ${columns}`);

    // FROM clause
    parts.push(` FROM ${this.tableName}`);


    // WHERE clause
    if (this.whereConditions.length > 0) {
      // check condition
      const conditions = this.whereConditions.map((c, i) => {

        // refactor column name in snake-case
        c.column = this.hydrator.camelToSnakeCase(c.column);

        if (c.operator === 'IS NULL' || c.operator === 'IS NOT NULL') {
          return `${c.column} ${c.operator}`;
        }

        return `${c.column} ${c.operator} $${this.whereParams[i]}`;
      });

      parts.push(` WHERE ${conditions.join(' AND ')}`);
    }

    // check if JSON check exist
    if(this.conditions.length){
      // check if whereCondition has been set
      const checkJson = this.whereConditions.length > 0 ? 'AND' : ' WHERE'
      // set the where JSON sql
      const whereClause = this.conditions.length > 0 ? ` ${checkJson} ${this.conditions.join(' AND ')}` : '';

      parts.push(whereClause);
    }

    // ORDER BY clause
    if (this.orderByColumns.length > 0) {
      const orderParts = this.orderByColumns.map(
        // refactor column name in snake-case
        o => `${o.column} ${o.direction}`
      );
      parts.push(` ORDER BY ${orderParts.join(', ')}`);
    }

    // LIMIT clause
    if (this.limitValue !== null) {
      parts.push(` LIMIT ${this.limitValue}`);
    }

    // OFFSET clause
    if (this.offsetValue !== null) {
      parts.push(` OFFSET ${this.offsetValue}`);
    }

    // FOR UPDATE / FOR SHARE on the parent rows (nothing on SQLite)
    if (this.rowLock) {
      const { mode, options } = this.rowLock;
      parts.push(this.dialect.lockClause({ mode, noWait: options.noWait === true, skipLocked: options.skipLocked === true, of: [] }));
    }

    // the related rows are loaded by execute(), each by its own model, once the parent rows are known
    return [{ sql: parts.join(''), params: [...this.params] }];
  }



  /**
   * Run this query and the queries of its relations on the write database (DATABASE_URL, or the writes of database-config.ts) instead
   * of a read replica: for a read that must see a write made just before.
   */
  usePrimary(): this
  {
    this.onPrimary = true;
    return this;
  }

  /**
   * Lock the parent rows until the transaction ends (FOR UPDATE); with `{ related: true }`, the rows of the relations
   * too, each in its own locked query. Only inside a transaction; `noWait` / `skipLocked` as on QueryBuilder (with
   * `related`, skipLocked also leaves out the related rows another transaction holds). Nothing is added on SQLite.
   *
   *   await DB.transaction(async () => {
   *     const order = await orderTable.with(orderTable.items()).where('id', id).lockForUpdate({ related: true }).first();
   *   });
   */
  lockForUpdate(options: RelationLockOptions = {}): this
  {
    this.checkLockOptions('update', options);
    this.rowLock = { mode: 'update', options };
    return this;
  }

  /** Lock the parent rows (and with `{ related: true }` the related rows) against changes until the transaction ends (FOR SHARE). */
  sharedLock(options: RelationLockOptions = {}): this
  {
    this.checkLockOptions('share', options);
    this.rowLock = { mode: 'share', options };
    return this;
  }

  // the first row with its relations, or null
  async first(): Promise<any>
  {
    const rows = await this.limit(1).execute();

    return rows[0] ?? null;
  }

  /** The rows with their relations: the same as execute(). */
  async get(): Promise<any>
  {
    return this.execute();
  }

  // the related rows locked like the parents (their own query, their own table)
  private lockRelated(related: ReturnType<RelatedQueryModel['selectQuery']>, table: string): void
  {
    const { mode, options } = this.rowLock!;
    const lock = mode === 'update' ? related.lockForUpdate : related.sharedLock;
    if (!lock) throw new LakesError(`LakesORM: ${QueryWithBuilder.lockCall(mode)} with related: the query of ${table} can't lock its rows`);
    lock.call(related, { noWait: options.noWait, skipLocked: options.skipLocked });
  }

  // the hidden key columns the parents kept for the relations, removed once they are attached
  private withoutHiddenKeys(rows: Row[]): Row[] {
    const hidden = super.hiddenInRows();
    const keys = [...new Set(this.tableKeys)].filter((key) => hidden.includes(this.hydrator.camelToSnakeCase(key)));
    if (keys.length > 0) for (const row of rows) for (const key of keys) delete row[key];
    return rows;
  }

  // run the queries: the rows with their relations
  async execute(): Promise<any>
  {
    const queries =  this.build();

    this.checkLockInTransaction(this.rowLock?.mode);
    const parents = await this.connection.readRows(queries[0], { primary: this.onPrimary || this.rowLock !== null });
    const responseOne: Row[] = await this.hydrator.hydrateAll(parents) as Row[];

    // no relation asked or no parent found: nothing to attach
    if (this.targets.length === 0 || responseOne.length === 0) {
      return this.withoutHiddenKeys(responseOne);
    }

    // loop in the relations
    for (let relation = 0; relation < this.targets.length; relation++) {

      const foreignKey: string = this.foreignKeys[relation];

      // the column of this table the foreign key points at: id unless tableKey says otherwise
      const tableKey: string = this.tableKeys[relation];

      // the parents' key values, which the related rows are fetched by
      const keysList: unknown[] = responseOne.map(item => item[tableKey]);

      if (keysList.some(key => key === undefined)) {
        throw new LakesError(`withOnly() needs the ${tableKey} column of the parent table to be selected`);
      }

      // the related model loads its own rows, with its own column casing, decryption and hidden columns;
      // the foreign key stays in them until they are matched
      const related = this.targets[relation].selectQuery();
      if (this.onPrimary) related.usePrimary();
      if (this.rowLock?.options.related) this.lockRelated(related, this.targets[relation].tableName);
      related.makeVisible?.(foreignKey);
      const relatedHidden = (this.targets[relation].hidden ?? []).map((column) => this.hydrator.camelToSnakeCase(column));
      const responseTwo: Row[] = await related
        .whereIn(this.hydrator.camelToSnakeCase(foreignKey), keysList)
        .execute();

      // loop in the parent and set child
      for (let index = 0; index < responseOne.length; index++) {

        // get the parent element
        let element = responseOne[index];

        // check all child that belong to the parent
        const result = responseTwo.filter((item) => element[tableKey] == item[foreignKey]);

        // a one-to-one relation gets only the first matching row
        element[this.tablesRelations[relation]] = this.relationshipType[relation]?.toLocaleLowerCase() == 'one' ? result[0] : result;
      }

      // matched: a hidden foreign key leaves the related rows
      if (relatedHidden.includes(this.hydrator.camelToSnakeCase(foreignKey))) {
        for (const item of responseTwo) delete item[foreignKey];
      }
    }

    return this.withoutHiddenKeys(responseOne);
  }
}