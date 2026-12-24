// query-builder.ts
import type { BuiltQuery, WhereCondition } from "../interfaces/structure";
import type { DatabaseSchema } from "../interfaces/schema";
import type { ColumnNames, ColumnType, JSONValue, Operator, ValueOperator } from "../types/type-db";
import { LakesPool } from "../tools/lakes-pool";
import type { LakesHydrator } from "../hydrator/lakes-hydrator";
import type { LakesOrm } from "../interfaces/driver";
import { belongsTo } from "../interfaces/belongto";
import { LakesError } from "../tools/lakes-error";
import type { RelatedQueryModel } from '../interfaces/belongto';

// a row as loaded, before the relations are attached
type Row = Record<string, unknown>;

// The main query builder class
// T is the current table type, S is the full schema
export class QueryWithBuilder<T extends object, S extends object = DatabaseSchema> {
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

  constructor(table: string, encryptedColumns: string[]  = []) {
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

  // Select all columns
  selectAll(): this {
    this.selectedColumns = ['*'];
    return this;
  }

  // selete also  only this table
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

    // push the foreign key
    this.tableKeys.push(table.tableKey ?? 'id');

    // keep the related model: it loads its own rows
    this.targets.push(tableTwoRepository);
    // push the relationship type (one , one to may)
    this.relationshipType.push(table.type);

    return this;
  }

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
    const isNullCheck = operatorOrValue === 'IS NULL' || operatorOrValue === 'IS NOT NULL';
    const requested = (rest.length === 0 && !isNullCheck ? '=' : operatorOrValue) as string;
    const value = rest.length === 0 ? (isNullCheck ? undefined : operatorOrValue) : rest[0];

    // checked: the column name and the operator go into the SQL, the value goes in params
    const condition = this.hydrator.whereCondition(column, requested, value);

    // the placeholder this condition will use
    this.whereParams.push(this.params.length + 1);
    this.whereConditions.push({ column: condition.column, operator: condition.operator as Operator, value });
    if (condition.hasParam) this.params.push(condition.param);
    return this;
  }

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

  // Where a jsonb key contains a value (using @> containment operator)
  whereJsonContains<K extends ColumnNames<T>>(path: K, value: JSONValue): this {
    const paramKey = `$${this.params.length+1}`;
    // Converts path like "metadata" and checks containment
    this.conditions.push(
      `${this.hydrator.sqlName(path)} @> ${paramKey}::jsonb`
    );
    this.params.push(JSON.stringify(value));
    return this;
  }

  // Where a nested jsonb property equals a text/number value (using ->>)
  whereJsonEquals<K extends ColumnNames<T>>(column: K, jsonPath: string[], value: JSONValue): this {
    // the key names are parameters too, never SQL: settings -> $1::text ->> $2::text = $3
    const accessor = jsonPath.reduce((acc, key, idx) => {
      const op = idx === jsonPath.length - 1 ? '->>' : '->';
      this.params.push(key);
      return `${acc} ${op} $${this.params.length}::text`;
    }, this.hydrator.sqlName(column));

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

  // Build the final SQL query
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

    // the related rows are loaded by execute(), each by its own model, once the parent rows are known
    return [{ sql: parts.join(''), params: [...this.params] }];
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

  // run the queries: the rows with their relations
  async execute(): Promise<any>
  {
    const queries =  this.build();

    const responseOne: Row[] = await this.hydrator.hydrateAll(await this.connection.rows(queries[0])) as Row[];

    // no relation asked or no parent found: nothing to attach
    if (this.targets.length === 0 || responseOne.length === 0) {
      return responseOne;
    }

    // loop in the relations
    for (let relation = 0; relation < this.targets.length; relation++) {

      const foreignKey: string = this.foreignKeys[relation];

      // the column of this table the foreign key points at: id unless tableKey says otherwise
      const tableKey: string = this.tableKeys[relation];

      // Use the map() method to iterate over the list and return a new array of just the keys.
      const keysList: unknown[] = responseOne.map(item => item[tableKey]);

      if (keysList.some(key => key === undefined)) {
        throw new LakesError(`withOnly() needs the ${tableKey} column of the parent table to be selected`);
      }

      // the related model loads its own rows, with its own column casing and decryption
      const responseTwo: Row[] = await this.targets[relation].selectQuery()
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
    }

    return responseOne;
  }
}