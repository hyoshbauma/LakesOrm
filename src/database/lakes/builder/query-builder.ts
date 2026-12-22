// query-builder.ts
import type { BuiltQuery, WhereCondition } from "../interfaces/structure";
import type { DatabaseSchema } from "../interfaces/schema";
import { CryptoAes256C } from "../tools/crypto";
import type { CamelizeKeys } from "../types/type-case";
import type { ColumnNames, ColumnType, JSONValue, Operator, QualifiedColumn, QualifiedType, Selected, SelectedTypes, ValueOperator } from "../types/type-db";
import { Database } from "./database";
import { ColumnRef, type UpdateValues } from "./column-ref";

// The main query builder class
// T is the current table type, S is the full schema
// O is the row type of the table itself, what update() writes: T until joins add other tables' columns
export class QueryBuilder<T extends object, S extends object = DatabaseSchema, O extends object = T> extends Database {
  protected tableName: string;
  private selectedColumns: string[] = [];
  private whereConditions: WhereCondition[] = [];
  private orderByColumns: { column: string; direction: 'ASC' | 'DESC' }[] = [];
  private limitValue: number | null = null;
  private offsetValue: number | null = null;
  protected joins: string[] = [];
  private params: unknown[] = [];
  private conditions: string[] = [];
  private whereParams: number[] = [];

  // type only: the types of the selected columns, in order, once select() is called
  // (insertUsing() checks them against the columns they go into). Unknown before.
  declare readonly __selected?: unknown;

  constructor(table: string, encryptedColumns: string[]  = []) {
    super()
    this.tableName = this.camelToSnakeCase(table);
    this.encryptedColumns = encryptedColumns.map( columnKey => this.camelToSnakeCase(columnKey));
  }

  // Select specific columns with full type safety
  // Only allows columns that exist on the table type T
  // a column can carry its table, as a join needs for the columns both tables have: 'orders.id'
  // the query's type keeps the selected columns' types, in order: select('id', 'email') -> [number, string]
  select<const K extends QualifiedColumn<T>[]>(...columns: K): this & Selected<SelectedTypes<T, K>> {
    this.selectedColumns.push(...columns);
    return this as this & Selected<SelectedTypes<T, K>>;
  }

  // Select all columns
  selectAll(): this {
    this.selectedColumns = ['*'];
    return this;
  }

  // Add a WHERE condition with type-safe column and value
  // where<K extends ColumnNames<T>>(
  //   column: K,
  //   operator: NullOperator
  // ): this;
  // where('status', 'paid') means where('status', '=', 'paid')
  // the column can carry its table: where('orders.id', '=', 3)
  where<K extends QualifiedColumn<T>>(
    column: K,
    value: QualifiedType<T, K>
  ): this;
  where<K extends QualifiedColumn<T>>(
    column: K,
    operator: ValueOperator,
    value: QualifiedType<T, K>
  ): this;
  
  where<K extends QualifiedColumn<T>>(
    column: K,
    operatorOrValue: unknown,
    ...rest: unknown[]
  ): this {
    // two arguments: an equality, unless the second one is IS NULL / IS NOT NULL (whereNull uses that)
    const isNullCheck = operatorOrValue === 'IS NULL' || operatorOrValue === 'IS NOT NULL';
    const operator = (rest.length === 0 && !isNullCheck ? '=' : operatorOrValue) as Operator;
    const value = (rest.length === 0 ? (isNullCheck ? undefined : operatorOrValue) : rest[0]) as QualifiedType<T, K>;

    // the placeholder this condition will use
    this.whereParams.push(this.params.length + 1);
    this.whereConditions.push({ column, operator, value });
    if (operator !== 'IS NULL' && operator !== 'IS NOT NULL') {
      this.params.push(this.idParam(column, value, operator));
    }
    return this;
  }

  whereIn<K extends QualifiedColumn<T>>(column: K, values: QualifiedType<T, K>[]):this{
    // an empty list matches nothing
    if (values.length === 0) {
      this.conditions.push('FALSE');
      return this;
    }

    // in operator
    const paramKey = this.params.length+1;

    let sqlValue : string = '';
    // get the last element index
    const lastValue : number = values.length - 1;

    // loop into the values
    for (let index = 0; index < values.length; index++) {
      // const element = values[index];
      // check if is last element
      if(lastValue == index){
        //without commer if it is the last element
        sqlValue += `$${index + paramKey} `;
        continue;
      }
      // set the commer
      sqlValue += `$${index + paramKey} , `;
    }

    // Converts columns values
    this.conditions.push(
      `${this.camelToSnakeCase(column)} IN ( ${sqlValue} )`
    );

     // global params
    this.params.push(...values.map((value) => this.idParam(column, value)));

    return this;
  }

  // Where a jsonb key contains a value (using @> containment operator)
  whereJsonContains<K extends ColumnNames<T>>(path: K, value: JSONValue): this {
    const paramKey = `$${this.params.length+1}`;
    // Converts path like "metadata" and checks containment
    this.conditions.push(
      `${this.camelToSnakeCase(path)} @> ${paramKey}::jsonb`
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
    }, this.camelToSnakeCase(column));

    this.params.push(value);
    this.conditions.push(`${accessor} = $${this.params.length}`);
    return this;
  }

  // Convenience method for equality comparison
  whereEquals<K extends QualifiedColumn<T>>(
    column: K,
    value: QualifiedType<T, K>
  ): this {
    return this.where(column, '=', value);
  }

  // WHERE column IS NULL
  whereNull<K extends QualifiedColumn<T>>(column: K): this {
    return (this.where as Function).call(this, column, 'IS NULL');
  }

  // WHERE column IS NOT NULL
  whereNotNull<K extends QualifiedColumn<T>>(column: K): this {
    return (this.where as Function).call(this, column, 'IS NOT NULL');
  }

  // Add ordering with type-safe column names
  orderBy<K extends QualifiedColumn<T>>(
    column: K,
    direction: 'ASC' | 'DESC' = 'ASC'
  ): this {
    this.orderByColumns.push({ column, direction });
    return this;
  }

  // ORDER BY column DESC: newest first (createdAt by default)
  latest<K extends QualifiedColumn<T>>(column: K = 'createdAt' as K): this {
    return this.orderBy(column, 'DESC');
  }

  // ORDER BY column ASC: oldest first (createdAt by default)
  oldest<K extends QualifiedColumn<T>>(column: K = 'createdAt' as K): this {
    return this.orderBy(column, 'ASC');
  }

  // Limit results
  limit(count: number): this {
    this.limitValue = count;
    return this;
  }

  // Offset for pagination
  offset(count: number): this {
    this.offsetValue = count;
    return this;
  }

  // other names for limit and offset
  take(count: number): this {
    return this.limit(count);
  }

  skip(count: number): this {
    return this.offset(count);
  }

  // LIMIT / OFFSET for one page, pages counted from 1
  forPage(page: number, perPage: number = 15): this {
    return this.limit(perPage).offset((Math.max(page, 1) - 1) * perPage);
  }

  // the conditions of where(), whereIn(), whereNull() and the JSON ones, joined by AND; '' without any.
  // Their placeholders count from $1, in the order of whereValues()
  protected whereConditionsSql(): string {
    const conditions = this.whereConditions.map((c, i) => {

      // refactor column name in snake-case
      c.column = this.camelToSnakeCase(c.column);

      if (c.operator === 'IS NULL' || c.operator === 'IS NOT NULL') {
        return `${c.column} ${c.operator}`;
      }

      return `${c.column} ${c.operator} $${this.whereParams[i]}`;
    });

    return [...conditions, ...this.conditions].join(' AND ');
  }

  // the WHERE clause, with its leading space; '' without conditions
  protected whereClause(): string {
    const conditions = this.whereConditionsSql();

    return conditions ? ` WHERE ${conditions}` : '';
  }

  // the values of the WHERE placeholders
  protected whereValues(): unknown[] {
    return this.params.filter(p => p !== undefined);
  }

  // ---------------------------------------------------------------------------
  // Writes on the rows the query matches
  // ---------------------------------------------------------------------------

  // the tables a write goes through and the conditions that tie them to this table: none without joins
  protected writeJoins(_statement: 'update' | 'delete'): { tables: string[]; conditions: string[] } {
    return { tables: [], conditions: [] };
  }

  // a bare column belongs to `table`: userId -> orders.user_id
  protected qualify(column: string, table: string): string {
    const snake = this.camelToSnakeCase(column);

    return snake.includes('.') ? snake : `${table}.${snake}`;
  }

  /**
   * UPDATE the rows this query matches and return them:
   * `DB.table<User>('users').where('id', 1).update({ role: 'admin' })`.
   * Values are sent as parameters; `column('users.credit')` copies a column instead.
   * Without where(), every row of the table is updated.
   */
  async update(values: UpdateValues<O, T>): Promise<O[]> {
    const rows = await this.runQuery<O>(this.buildUpdate(values as Record<string, unknown>));

    return this.camelizeKeys(rows) as O[];
  }

  /** The SQL and parameters update() runs. */
  buildUpdate(values: Record<string, unknown>): BuiltQuery {
    const through = this.writeJoins('update');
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
    if (this.touchesUpdatedAt && !('updatedAt' in values)) sets.push('updated_at = NOW()');

    const conditions = [...through.conditions, ...[this.whereConditionsSql()].filter(Boolean)];

    let sql = `UPDATE ${this.tableName} SET ${sets.join(', ')}`;
    if (through.tables.length > 0) sql += ` FROM ${through.tables.join(', ')}`;
    if (conditions.length > 0) sql += ` WHERE ${conditions.join(' AND ')}`;

    return { sql: `${sql} RETURNING ${this.tableName}.*`, params };
  }

  /**
   * DELETE the rows this query matches and return how many went:
   * `DB.table('sessions').where('userId', 1).delete()`.
   * Without where(), every row of the table is deleted.
   */
  async delete(): Promise<number> {
    const query = this.buildDelete();
    const result: { rowCount?: number | null } = await this.lakesOrm.db.query(query.sql, query.params);

    return result.rowCount ?? 0;
  }

  /** The SQL and parameters delete() runs. */
  buildDelete(): BuiltQuery {
    const through = this.writeJoins('delete');
    const conditions = [...through.conditions, ...[this.whereConditionsSql()].filter(Boolean)];

    let sql = `DELETE FROM ${this.tableName}`;
    if (through.tables.length > 0) sql += ` USING ${through.tables.join(', ')}`;
    if (conditions.length > 0) sql += ` WHERE ${conditions.join(' AND ')}`;

    return { sql, params: this.whereValues() };
  }

  // Build the final SQL query
  build(): BuiltQuery {
    const parts: string[] = [];

    // SELECT clause
    let columns = this.selectedColumns.length > 0
      ? this.selectedColumns.join(', ')
      : '*';

    // refactor column name in snake-case 
    columns = this.camelToSnakeCase(columns);

    // with a join, pg keeps the last of several columns with the same name (id, created_at, ...):
    // list this table's columns last so its values win over the joined table's
    if (columns === '*' && this.joins.length > 0) columns = `*, ${this.tableName}.*`;

    parts.push(`SELECT ${columns}`);

    // FROM clause
    parts.push(` FROM ${this.tableName}`);

    // JOIN clauses
    if (this.joins.length > 0) {
      parts.push(' ' + this.joins.join(' '));
    }

    // WHERE clause
    parts.push(this.whereClause());

    // ORDER BY clause
    if (this.orderByColumns.length > 0) {
      const orderParts = this.orderByColumns.map(
        // refactor column name in snake-case 
        o => `${this.camelToSnakeCase(o.column)} ${o.direction}`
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

    return {
      sql: parts.join(''),
      params: this.whereValues()
    };
  }

  /**
   * Transforms the QueryBuilder into a COUNT operation.
   * Modifies the generic token to change downstream execution return types.
   */
  async count(): Promise<number> {
    const parts: string[] = [];

    // SELECT clause
    let columns = this.selectedColumns.length > 0
      ? this.selectedColumns.join(', ')
      : '*';

    // refactor column name in snake-case 
    columns = this.camelToSnakeCase(columns);
    
    parts.push(`SELECT COUNT(*)`);

    // FROM clause
    parts.push(` FROM ${this.tableName}`);

    // JOIN clauses
    if (this.joins.length > 0) {
      parts.push(' ' + this.joins.join(' '));
    }

    // WHERE clause
    parts.push(this.whereClause());

    const query : BuiltQuery =  {
      sql: parts.join(''),
      params: this.whereValues()
    };

    // { count: "5" }
    const data : any =  await this.executeOne(query);

    return  Number(data.count);
  }

  // get all the data from the query
  async getRows(): Promise<T[]>
  {
    const query =  this.build();

    return this.runQuery(query);
  }

  // run the SELECT: the rows, as get() returns them
  execute(): Promise<T[]>
  {
    return this.get();
  }

  // get all the data from the query
  async get(): Promise<T[]>
  {
    const query =  this.build();

    const data : T[]  = await this.camelizeList(await this.runQuery(query));

    return data;
  }

  // the first row, or null
  async first(): Promise<T | null>
  {
    return await this.limit(1).find() as T | null;
  }

  // the first row, or an error when there is none
  async firstOrFail(): Promise<T>
  {
    const row = await this.first();

    if (row == null) {
      throw new Error(`No query results for table [${this.tableName}]`);
    }

    return row;
  }

  // whether any row matches
  async exists(): Promise<boolean>
  {
    return (await this.count()) > 0;
  }

  // the values of one column; 'orders.id' comes back under its column name, id
  async pluck<K extends QualifiedColumn<T>>(column: K): Promise<QualifiedType<T, K>[]>
  {
    const rows = await this.select(column).get();
    const key = column.slice(column.lastIndexOf('.') + 1) as keyof T;

    return rows.map((row) => row[key] as QualifiedType<T, K>);
  }

  // get only the first data
  async find(): Promise<CamelizeKeys<T> | null >
  {
    const query =  this.build();

    const data : any = await this.executeOne(query);

    if(data == null)
    {
      return null;
    }

    return this.camelizeKeys(data);
  }
}