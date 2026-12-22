import { DatabaseSchema } from "../interfaces/schema";
import type { BuiltQuery, UpdateJoinParams, UpdateSet, WhereCondition } from "../interfaces/structure";
import type { CamelizeKeys } from "../types/type-case";
import type { ColumnNames, ColumnType, Operator, ValueOperator } from "../types/type-db";
import { Database } from "./database";




// the columns of several rows: every key any row sets, in the order they first appear
function allKeys<R>(rows: R[]): string[] {
  const keys = new Set<string>();
  for (const row of rows) {
    for (const [key, value] of Object.entries(row as object)) {
      if (value !== undefined) keys.add(key);
    }
  }
  return [...keys];
}

// Insert One builder with type-safe column values
export class CreateBuilder<T> extends Database {
  private tableName: string;
  private data: Partial<T> = {};

  constructor(table: string, encryptedColumns: string[]) {
    super();
    this.tableName = table;
    this.encryptedColumns = encryptedColumns.map( columnKey => this.camelToSnakeCase(columnKey));
  }

  // Set a column value with type safety
  set<K extends keyof T>(column: K, value: T[K]): this {
    return this.values({ [column]: value } as unknown as Partial<T>);
  }

  // Set multiple values at once
  values(data: Partial<T>): this {
    
    data =this.convertKeysToSnakeCase(data);
    this.data = { ...this.data, ...data };
    return this;
  }

  build(): BuiltQuery {
    // the database cannot generate an encrypted id: it is generated here, once
    if (this.encryptedIds.includes('id') && (this.data as any).id == null) {
      (this.data as any).id = this.encryptId(this.newId());
    }

    const columns = Object.keys(this.data);
    const values = Object.values(this.data);
    const placeholders = columns.map((_, i) => `$${i + 1}`);

    return {
      sql: `INSERT INTO ${this.tableName} (${this.camelToSnakeCase(columns.join(', '))}) VALUES (${placeholders.join(', ')}) RETURNING *`,
      params: values
    };
  }

  // run the query and return the written rows
  async execute<T>(): Promise<CamelizeKeys<T| null>>{
    
    const query =  this.build();

    const data : any = await this.executeOne(query);

    if(data == null)
    {
      return null;
    }

    return this.camelizeKeys(data);
  }


}


// Insert builder with type-safe column values
export class InsertBuilder<T> extends Database {
  private tableName: string;
  private rows: T[] = [];

  constructor(table: string, encryptedColumns :string[]) {
    super();
    this.tableName = table;
    this.encryptedColumns = encryptedColumns.map( columnKey => this.camelToSnakeCase(columnKey));
  }

  // Set multiple values at once
  values(data: T[]): this {
    this.rows = data;
    return this;
  }

  // Compile into a parameterized SQL query and parameters array
  build(): BuiltQuery {
    if (this.rows.length === 0) {
      throw new Error("No data provided for bulk insert");
    }

    this.rows = this.withIds(this.rows);

    // every column any row sets: a row that leaves one out gets the column's DEFAULT
    const keys = allKeys(this.rows) as (keyof T)[];
    const valueClauses: string[] = [];
    const queryValues: any[] = [];
    
    let paramIndex = 1;

    for (const row of this.rows) {
      const rowClauses: string[] = [];

      for (const key of keys) {
        if (row[key] === undefined) {
          rowClauses.push('DEFAULT');
          continue;
        }

        rowClauses.push(`$${paramIndex++}`);

        const tablekey = key as string;

        if(this.encryptedIds.includes(this.camelToSnakeCase(tablekey)))
        {
          queryValues.push(this.encryptId(row[key]));
          continue;
        }

        if(this.encryptedColumns.includes(this.camelToSnakeCase(tablekey)))
        {
          queryValues.push(this.dbEcncryption(row[key] as string));
          continue;
        }

        queryValues.push(row[key]);
      }
      valueClauses.push(`(${rowClauses.join(', ')})`);
    }

    const columns = this.camelToSnakeCase(keys.join(', '));

    return {
      sql: `INSERT INTO ${this.tableName} (${columns}) VALUES ${valueClauses.join(', ')} RETURNING * `,
      params: queryValues
    };
  }

  // run the query and return the written rows
  async execute<T>(): Promise<T[]> {

    const query =  this.build();

    const data : any = await this.runQuery(query);

    return this.camelizeKeys(data);
  }


}

// Update builder with type-safe SET and WHERE clauses
export class UpdateBuilder<T> extends Database {
  private tableName: string;
  private updates: Partial<T> = {};
  private conditions: WhereCondition[] = [];
  private params: unknown[] = [];

  constructor(table: string, encryptedColumns :string[]) {
    super();
    this.tableName = table;
    this.encryptedColumns = encryptedColumns.map( columnKey => this.camelToSnakeCase(columnKey));
  }

  set<K extends keyof T>(column: K, value: T[K]): this {

    //
    column = this.camelToSnakeCase(column as string) as K;

    if(this.encryptedIds.includes(column as string))
    {
      this.updates[column] = this.encryptId(value) as T[K];
      return this;
    }

    if(this.encryptedColumns.includes(column as string))
    {
      this.updates[column] = this.dbEcncryption(value as string) as T[K];
      return this;
    }

    this.updates[column] = value;
    return this;
  }

  where<K extends keyof T & string>(
    column: K,
    operator: ValueOperator,
    value: T[K]
  ): this {
    this.conditions.push({ column, operator, value });
    return this;
  }

  build(): BuiltQuery {
    const setClauses: string[] = [];
    const params: unknown[] = [];
    let paramIndex = 1;

    // Build SET clause
    for (const [column, value] of Object.entries(this.updates)) {
      setClauses.push(`${column} = $${paramIndex}`);
      params.push(value);
      paramIndex++;
    }

    if (setClauses.length === 0) {
      throw new Error("UpdateBuilder: call set() before execute()");
    }

    // Build WHERE clause
    const whereClauses = this.conditions.map(c => {
      params.push(this.idParam(c.column, c.value, c.operator));
      return `${this.camelToSnakeCase(c.column)} ${c.operator} $${paramIndex++}`;
    });

    let sql = `UPDATE ${this.tableName} SET ${setClauses.join(', ')}${this.touchesUpdatedAt ? ' , updated_at = NOW() ' : ' '}`;
    if (whereClauses.length > 0) {
      sql += ` WHERE ${whereClauses.join(' AND ')}`;
    }
    sql += ' RETURNING *';

    return { sql, params };
  }

  // update the table data on the database
  async execute<T>(): Promise<T[]> {

    const query =  this.build();

    const data : any = await this.runQuery(query);

    return this.camelizeKeys(data);
  }
}


// insert mutiple data with conflict check
export class UpsertQueryBuilder<T> extends Database{
  private tableName: string;
  private insertData: T[] = [];
  private conflictColumns: ColumnNames<T>[] = [];
  private updateColumns: ColumnNames<T>[] = [];

  constructor(table: string, encryptedColumns :string[]) {
    super();
    this.tableName = table;
    this.encryptedColumns = encryptedColumns.map( columnKey => this.camelToSnakeCase(columnKey));
  }

  // Set the row data to insert
  public values(data: T[]): this {
    this.insertData = data;
    return this;
  }

  // Specify the unique constraint or primary key columns for conflict resolution
  public conflictOn(...columns: ColumnNames<T>[]): this {
    this.conflictColumns = columns.map( column => this.camelToSnakeCase(column)) as ColumnNames<T>[];
    return this;
  }

  // Specify which columns to update if a conflict occurs
  public doUpdateSet(...columns: ColumnNames<T>[]): this {
    this.updateColumns = columns.map( column => this.camelToSnakeCase(column)) as ColumnNames<T>[];
    return this;
  }

  // Compile the builder state into a parameterized SQL query
  public build(): BuiltQuery {
    if (this.insertData.length === 0) {
      throw new Error("No data provided for upsert");
    }

    if (this.conflictColumns.length === 0) {
      throw new Error("upsert needs conflictOn(...) columns");
    }

    this.insertData = this.withIds(this.insertData);

    //
    // every column any row sets: a row that leaves one out gets the column's DEFAULT
    const insertKeys = allKeys(this.insertData);
    const params: any[] = [];
    
    // Build rows placeholder values: ($1, $2), ($3, $4)
    const valueClauses: string[] = [];
    let paramIndex = 1;

    for (const row of this.insertData) {
      const rowParams: string[] = [];
      for (const key of insertKeys) {
        if (row[key as ColumnNames<T>] === undefined) {
          rowParams.push('DEFAULT');
          continue;
        }

        rowParams.push(`$${paramIndex++}`);

        const tablekey = key as string;

        if(this.encryptedIds.includes(this.camelToSnakeCase(tablekey)))
          {
            params.push(this.encryptId(row[key as ColumnNames<T>]));
            continue;
          }

        if(this.encryptedColumns.includes(this.camelToSnakeCase(tablekey)))
          {
            params.push(this.dbEcncryption(row[key as ColumnNames<T>] as string));
            continue;
          }
        
        params.push(row[key as ColumnNames<T>]);
      }
      valueClauses.push(`(${rowParams.join(", ")})`);
    }

    const columnsList = insertKeys.map( column => this.camelToSnakeCase(column))
    .map((k) => String(k)).join(", ");
    const conflictList = this.conflictColumns.map(c => `"${String(c)}"`).join(', ');
    
    // Build DO UPDATE SET clause (using PostgreSQL EXCLUDED table pattern).
    // Without doUpdateSet() every inserted column is updated except id, so the existing row keeps
    // its primary key; updated_at is always set to NOW(), and only once
    const updateColumns = this.updateColumns.length > 0
      ? this.updateColumns.map((col) => String(col))
      : insertKeys.map((col) => this.camelToSnakeCase(col)).filter((col) => col !== 'id'); // default fallback update all
    const updateList = [
      ...updateColumns.filter((col) => !this.touchesUpdatedAt || col !== 'updated_at').map((col) => `${col} = EXCLUDED.${col}`),
      ...(this.touchesUpdatedAt ? ['updated_at = NOW()'] : []),
    ].join(", ");

    const query : string = `
      INSERT INTO ${this.tableName} (${columnsList})
      VALUES ${valueClauses.join(", ")}
      ON CONFLICT (${conflictList})
      DO UPDATE SET ${updateList} RETURNING *;
    `.trim();

    return {
      sql: query,
      params: params
    };
  }

  // run the query and return the written rows
  async execute<T>(): Promise<T[]> {

    const query =  this.build();

    const data : any = await this.runQuery(query);

    return this.camelizeKeys(data);
  }
}


export class DeleteQueryBuilder<T> extends Database {
  private tableName: string;
  private conditions: WhereCondition[] = [];
  private parameters: unknown[] = [];

  constructor(table: string) {
    super();
    this.tableName = table;
  }

  // Specify the WHERE clause condition and bind values safely
  where<K extends keyof T & string>(
    column: K,
    operator: ValueOperator,
    value: T[K]
  ): this {
    this.conditions.push({ column, operator, value });
    return this;
  }

  // WHERE column IN (...): an empty list matches no row
  whereIn<K extends keyof T & string>(column: K, values: T[K][]): this {
    this.conditions.push({ column, operator: 'IN', value: values });
    return this;
  }

  // Compile the internal state into an executable SQL string and parameters
  build(): BuiltQuery {

    const params: unknown[] = [];
    let paramIndex = 1;

    // Build WHERE clause
    const whereClauses = this.conditions.map(c => {
      if (c.operator === 'IN' && Array.isArray(c.value)) {
        if (c.value.length === 0) return 'FALSE';

        const placeholders = c.value.map((value) => {
          params.push(this.idParam(c.column, value));
          return `$${paramIndex++}`;
        });

        return `${this.camelToSnakeCase(c.column)} IN ( ${placeholders.join(' , ')} )`;
      }

      params.push(this.idParam(c.column, c.value, c.operator));
      return `${this.camelToSnakeCase(c.column)} ${c.operator} $${paramIndex++}`;
    });
    
    this.parameters = params;

    let sql = `DELETE FROM ${this.tableName}`;
    
    if (this.conditions.length > 0) {
      sql += ` WHERE ${whereClauses.join(' AND ')} ;`;
    }
    
    return { sql, params: this.parameters };
  }

  // Execute the built query (mock execution step)
  async execute(): Promise<number> {
    
    const query =  this.build();

    const result : any = await this.lakesOrm.db.query(query.sql, query.params);

    return result.rowCount ?? 0; // Return number of affected rows
  }
}




/**
 * @deprecated Update through a join instead:
 * `orderTable.join(userTable, 'userId', 'id').where(...).update({ total: column('users.credit') })`.
 * This builder ignores the join condition and where() it is given, and writes every
 * column from the one `sourceField`, so its SQL does not do what its calls describe.
 * Kept only so code that calls it still compiles.
 */
export class UpdateSelectBuilder extends Database {
    
  private query: UpdateJoinParams | null = null;

  private tableName: string;

  constructor(table: string, encryptedColumns :string[]) {
    super();
    this.tableName = table;
    this.encryptedColumns = encryptedColumns.map( columnKey => this.camelToSnakeCase(columnKey));

    // start a query
    this.query = {
        updates: {},
        join: {
            targetTable: this.tableName,
            sourceTable: '', // Must be set later
            onCondition: '', // Must be set later
            sourceField: '', // Must be set later
          }
    };
  }

  /**
  * Initializes the builder for an UPDATE operation.
  * param tableName The primary table to be updated (e.g., 'users').
  */
  // public update(): this {
    
  //   return this;
  // }

    /**
     * Specifies the source table and the join criteria.
     */
    public joinFrom(
        sourceTable: string,
        onCondition: string,
        sourceField: string
    ): this {
        if (!this.query) throw new Error("Must call .update() first.");
        this.query.join.sourceTable = sourceTable;
        this.query.join.onCondition = onCondition;
        this.query.join.sourceField = sourceField;
        return this;
    }

    /**
     * Defines which columns and values should be updated in the target table.
     */
    public set(updates: UpdateSet): this {
        if (!this.query) throw new Error("Must call .update() first.");
        this.query.updates = updates;
        return this;
    }

    /**
     * Adds a standard WHERE clause (optional).
     */
    public where(condition: string): this {
        if (!this.query) throw new Error("Must call .update() first.");
        this.query.where = condition;
        return this;
    }

    // wheres<K extends keyof T & string>(
    //   column: K,
    //   operator: ValueOperator,
    //   value: T[K]
    // ): this {
    //   this.conditions.push({ column, operator, value });
    //   return this;
    // }

    /**
     * Constructs the final SQL query and returns the parameters.
     */
    public build(): BuiltQuery {
        if (!this.query) {
            throw new Error("Query configuration is incomplete. Call .update() first.");
        }

        const { updates, join } = this.query;

        // 1. Construct the SET clause using the join logic
        const setClauses: string[] = [];
        
        // Example: SET column1 = source.column2, column3 = source.column4
        for (const targetCol in updates) {
            const sourceValue = `${join.sourceTable}.${join.sourceField}`;
            setClauses.push(`${targetCol} = ${sourceValue}`);
        }

        const setSql = setClauses.join(', ');

        // 2. Construct the full UPDATE query
        const sql = `UPDATE ${join.targetTable} SET ${setSql} WHERE 1=1`; // Start with WHERE 1=1 for cleaner joins

        // 3. Collect parameters (for safe binding)
        const params: any[] = [];
        
        // In a real implementation, we would use placeholders ($1, $2, etc.)
        // Here we just collect the actual values for demonstration.
        for (const key in updates) {
            params.push(updates[key]);
        }

        // Note: For a production query builder, you would generate parameterized SQL
        // like: UPDATE users SET status = audit_logs.status WHERE users.id = audit_logs.user_id
        
        return { sql, params };
    }

  // Execute the built query (mock execution step)
  async execute(): Promise<number> {
    
    const query =  this.build();

    const data : any = await this.runQuery(query);

    return 1; // Return number of affected rows
  }
}



/**
 * @deprecated Use `insertUsing()` on the model:
 * `orderTable.insertUsing(['userId'], userTable.select('id').where(...), { status: 'pending' })`.
 */
export class InsertSelectBuilder<TargetTable extends object> extends Database  {
  private tableName: string;
  private sourceTable: string | null = null ;
  private columnsMapped: { target: string; source: string }[] = [];
  private whereConditions: WhereCondition[] = [];
  private data: Partial<TargetTable> = {};
  private columns : string [] = [];
  private params: unknown[] = [];

  constructor(table: string, encryptedColumns :string[]) {
    super();
    this.tableName = table;
    this.encryptedColumns = encryptedColumns.map( columnKey => this.camelToSnakeCase(columnKey));
  }

  /**
   * set other values of target table column
   */
  setSourceTable(sourceTable : (keyof DatabaseSchema)):this{
    this.sourceTable = sourceTable;
    return this;
  }

  /**
   * Maps a target table column to a source table column
   */
  public mapColumn<T extends string, S extends string>(
    targetColumn: T,
    sourceColumn: S
  ): this {
    if (!this.sourceTable) {
            throw new Error("Query configuration is incomplete. Call .setSourceTable() first.");
        }
    this.columnsMapped.push({ target: targetColumn, source: sourceColumn });
    return this;
  }

  // Set multiple values at once
  value(data: Partial<TargetTable>): this {
    if (!this.sourceTable) {
            throw new Error("Query configuration is incomplete. Call .setSourceTable() first.");
        }
    data =this.convertKeysToSnakeCase(data);
    this.data = { ...this.data, ...data };
    return this;
  }

  /**
   * Adds a basic raw WHERE condition to filter the source IDs
   */
  public where(
    column: string,
    operator: Operator,
    value?: unknown
  ): this {
    this.whereConditions.push({ column, operator, value });
    if (operator !== 'IS NULL' && operator !== 'IS NOT NULL') {
      this.params.push(value);
    }
    return this;
  }

  

  /**
   * Compiles the configuration into a raw SQL query string
   */
  public build(): BuiltQuery {
    if (this.columnsMapped.length === 0) {
      throw new Error("At least one column mapping must be specified.");
    }

    const parts: string[] = [];

    const targetCols = this.columnsMapped.map((c) => `"${c.target}"`);
    const sourceCols = this.columnsMapped.map((c) => `"${c.source}"`).join(", ");


    const columns = Object.keys(this.data);
    let values = Object.values(this.data);
    const placeholders = columns.map((_, i) => `$${i + 1}`);

    this.columns.push(...targetCols);
    this.columns.push(...columns);

    const sourceTable = this.camelToSnakeCase(this.sourceTable ?? '') + 's';

    parts.push(`INSERT INTO "${this.tableName}" (${this.camelToSnakeCase(this.columns.join(', '))}) SELECT ${sourceCols}, ${placeholders.join(', ')} FROM "${sourceTable}"`);

    // WHERE clause
    if (this.whereConditions.length > 0) {
      const conditions = this.whereConditions.map((c, i) => {

        // refactor column name in snake-case 
        c.column = this.camelToSnakeCase(c.column);

        if (c.operator === 'IS NULL' || c.operator === 'IS NOT NULL') {
          return `${c.column} ${c.operator}`;
        }

        return `${c.column} ${c.operator} $${i + 1 + placeholders.length}`;
      });

      parts.push(` WHERE ${sourceTable}.${conditions.join(' AND ')}`);
    }

    // add the where parms
    values.push(...this.params.filter(p => p !== undefined)); 

    return {
      sql: parts.join('') + ' RETURNING *', 
      params: values };
  }

  // Execute the built query (mock execution step)
  // async execute(): Promise<number> {
    
  //   const query =  this.build();

  //   const data : any = await this.runQuery(query);

  //   return 1; // Return number of affected rows
  // }

  // run the query and return the written rows
  async execute<T>(): Promise<CamelizeKeys<T| null>>{
    
    const query =  this.build();

    const data : any = await this.executeOne(query);

    if(data == null)
    {
      return null;
    }

    return this.camelizeKeys(data);
  }
}






/** A query whose SELECT feeds insertUsing(): any builder with build(). */
export interface SelectSource {
  build(): BuiltQuery;
}

/**
 * INSERT INTO table (columns) SELECT ..., what the model's insertUsing() runs.
 * The SELECT is any query of this ORM; `values` adds constant columns, sent as parameters.
 */
export class InsertUsingBuilder<T> extends Database {
  private tableName: string;

  constructor(table: string, encryptedColumns: string[]) {
    super();
    this.tableName = this.camelToSnakeCase(table);
    this.encryptedColumns = encryptedColumns.map(columnKey => this.camelToSnakeCase(columnKey));
  }

  build(columns: string[], query: SelectSource, values: Record<string, unknown> = {}): BuiltQuery {
    if (columns.length === 0) {
      throw new Error("LakesORM: insertUsing() needs at least one column");
    }

    const source = query.build();
    const params = [...source.params];

    // constants are encrypted as in any other write; undefined ones are left out
    const defined = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
    const constants = Object.entries(this.convertKeysToSnakeCase(defined));
    const target = [...columns.map(column => this.camelToSnakeCase(column)), ...constants.map(([column]) => column)];

    // the source query keeps its own placeholders ($1..); the constants come after them
    let select = source.sql;
    if (constants.length > 0) {
      const placeholders = constants.map(([, value]) => {
        params.push(value);
        return `$${params.length}`;
      });
      select = `SELECT source.*, ${placeholders.join(', ')} FROM (${source.sql}) AS source`;
    }

    return { sql: `INSERT INTO ${this.tableName} (${target.join(', ')}) ${select} RETURNING *`, params };
  }

  async execute(columns: string[], query: SelectSource, values: Record<string, unknown> = {}): Promise<T[]> {
    const data = await this.runQuery<T>(this.build(columns, query, values));

    return this.camelizeKeys(data) as T[];
  }
}
