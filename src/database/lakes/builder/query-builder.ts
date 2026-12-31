// query-builder.ts
// QueryBuilder: a typed SELECT on one table (select, where, order, limit, aggregates), and update() /
// delete() on the rows it matches. Reads go to a read replica when there is one (LakesPool.readRows()).
import type { BuiltQuery, WhereCondition } from "../interfaces/structure";
import type { Aliased, AliasedRow, ColumnNames, JSONValue, Operator, QualifiedColumn, QualifiedType, SelectAliases, SelectColumn, Selected, SelectedTypes, ValueOperator } from "../types/type-db";
import { BuilderCore, ColumnRef } from "../abstracts/builder-core";
import type { UpdateValues } from "../types/type-db";
import { LakesError } from "../tools/lakes-error";
import { LakesCrypto } from "../tools/lakes-crypto";
import { LakesPool } from "../pools/lakes-pool";
import type { LockMode, LockOptions, RowLock } from "../interfaces/lock";

// The main query builder class
// T is the current table type
// O is the row type of the table itself, what update() writes: T until joins add other tables' columns
export class QueryBuilder<T extends object, O extends object = T> extends BuilderCore {
  protected tableName: string;
  private selectedColumns: string[] = [];
  private whereConditions: WhereCondition[] = [];
  private orderByColumns: { column: string; direction: 'ASC' | 'DESC' }[] = [];
  private limitValue: number | null = null;
  private offsetValue: number | null = null;
  private groupByColumns: string[] = [];
  // aliases whose values are read back differently: COUNT/SUM/AVG as numbers, aliases of encrypted columns and ids decrypted
  private readonly aliasReaders = new Map<string, 'number' | 'value' | 'id'>();
  protected joins: string[] = [];
  // the hidden columns (snake_case) of each joined table, by table name
  protected joinedHidden = new Map<string, string[]>();
  private params: unknown[] = [];
  private conditions: string[] = [];
  private whereParams: number[] = [];
  // usePrimary(): the SELECT runs on the write database (DATABASE_URL, or the writes of database-config.ts), not on a read replica
  private onPrimary = false;
  // lockForUpdate() / sharedLock(): the lock the SELECT takes on the rows it reads, until the transaction ends
  private rowLock: { mode: LockMode; options: LockOptions } | null = null;
  // an aggregate in the SELECT (selectCount(), selectSum()...): rows can't be locked then
  private aggregated = false;

  // type only: the types of the selected columns, in order, once select() is called
  // (insertUsing() checks them against the columns they go into). Unknown before.
  declare readonly __selected?: unknown;
  // type only: the keys aliases add to the rows ({ contact: string }). Unknown without aliases.
  declare readonly __aliases?: unknown;

  // the table name is checked for SQL; the encrypted columns are kept in snake_case, as in the rows
  constructor(table: string, encryptedColumns: string[]  = []) {
    super();
    this.tableName = this.hydrator.sqlName(table, 'table');
    this.encryptedColumns = encryptedColumns.map( columnKey => this.hydrator.camelToSnakeCase(columnKey));
  }

  // Select specific columns with full type safety
  // Only allows columns that exist on the table type T
  // a column can carry its table, as a join needs for the columns both tables have: 'orders.id'
  // the query's type keeps the selected columns' types, in order: select('id', 'email') -> [number, string]
  // a column can be given an alias, the key it gets in the rows: select('users.email as contact') -> { contact }
  select<const K extends SelectColumn<T>[]>(...columns: K): this & Selected<SelectedTypes<T, K>> & Aliased<SelectAliases<T, K>> {
    const sql = columns.map((column) => this.selectSql(column));
    this.selectedColumns.push(...sql);
    return this as this & Selected<SelectedTypes<T, K>> & Aliased<SelectAliases<T, K>>;
  }

  /** COUNT(*) or COUNT(column) under an alias, as a number: selectCount('total'), selectCount('orders.id', 'orders'). */
  selectCount<const A extends string>(alias: A): this & Aliased<{ [P in A]: number }>;
  selectCount<const A extends string>(column: QualifiedColumn<T>, alias: A): this & Aliased<{ [P in A]: number }>;
  selectCount(...args: string[]): unknown {
    const [column, alias] = args.length === 1 ? ['*', args[0]!] : [args[0]!, args[1]!];
    return this.aggregate('COUNT', column, alias, 'number');
  }

  /** SUM(column) under an alias, as a number (null when no row has a value): selectSum('price', 'revenue'). */
  selectSum<K extends QualifiedColumn<T>, const A extends string>(column: K, alias: A): this & Aliased<{ [P in A]: number | null }> {
    return this.aggregate('SUM', column, alias, 'number');
  }

  /** AVG(column) under an alias, as a number (null when no row has a value): selectAvg('price', 'averagePrice'). */
  selectAvg<K extends QualifiedColumn<T>, const A extends string>(column: K, alias: A): this & Aliased<{ [P in A]: number | null }> {
    return this.aggregate('AVG', column, alias, 'number');
  }

  /** MIN(column) under an alias, with the column's type (null when no row has a value): selectMin('price', 'cheapest'). */
  selectMin<K extends QualifiedColumn<T>, const A extends string>(column: K, alias: A): this & Aliased<{ [P in A]: Exclude<QualifiedType<T, K>, undefined> | null }> {
    return this.aggregate('MIN', column, alias);
  }

  /** MAX(column) under an alias, with the column's type (null when no row has a value): selectMax('createdAt', 'lastOrder'). */
  selectMax<K extends QualifiedColumn<T>, const A extends string>(column: K, alias: A): this & Aliased<{ [P in A]: Exclude<QualifiedType<T, K>, undefined> | null }> {
    return this.aggregate('MAX', column, alias);
  }

  /** GROUP BY: one row per value of the columns, for selectCount(), selectSum() and the others. */
  groupBy(...columns: QualifiedColumn<T>[]): this {
    this.groupByColumns.push(...columns.map((column) => this.hydrator.sqlName(column)));
    return this;
  }

  // 'column as alias' in select(), and the names an alias may have
  private static readonly ALIAS = /^\s*(\S+)\s+as\s+(\S+)\s*$/i;
  private static readonly ALIAS_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

  // one entry of select() as SQL: 'users.email' -> users.email, 'users.email as contact' -> users.email AS contact
  private selectSql(entry: string): string {
    const match = QueryBuilder.ALIAS.exec(String(entry));
    if (!match) return this.hydrator.sqlName(entry);

    const [, column, alias] = match as unknown as [string, string, string];
    const source = this.hydrator.sqlName(column);
    if (source.endsWith('*')) {
      throw new LakesError(`LakesORM: select('${entry}'): * cannot have an alias; alias one column at a time`);
    }

    const name = this.aliasName(alias, `select('${entry}')`);
    // an alias of an encrypted column or id is read back decrypted, like the column
    const own = this.columnOfThisTable(source);
    if (own && this.encryptedColumns.includes(own)) this.aliasReaders.set(name, 'value');
    else if (own && this.encryptedIds.includes(own)) this.aliasReaders.set(name, 'id');

    return `${source} AS ${name}`;
  }

  // adds FN(column) AS alias to the SELECT; COUNT/SUM/AVG are read back as numbers. Throws a LakesError
  // for * with another function than COUNT, or for an encrypted column (except COUNT)
  private aggregate(fn: 'COUNT' | 'SUM' | 'AVG' | 'MIN' | 'MAX', column: string, alias: string, reader?: 'number'): any {
    const source = column === '*' && fn === 'COUNT' ? '*' : this.hydrator.sqlName(column);
    const call = `select${fn[0]}${fn.slice(1).toLowerCase()}('${column}')`;

    if (source.endsWith('*') && source !== '*') {
      throw new LakesError(`LakesORM: ${call} takes one column, not ${column}`);
    }
    // the database only sees the encrypted text: a sum, an average or a minimum of it means nothing
    const own = this.columnOfThisTable(source);
    if (fn !== 'COUNT' && own && (this.encryptedColumns.includes(own) || this.encryptedIds.includes(own))) {
      throw new LakesError(`LakesORM: ${call} cannot run on an encrypted column: the database only sees its encrypted value`);
    }

    const name = this.aliasName(alias, call);
    this.aggregated = true;
    if (reader) this.aliasReaders.set(name, reader);
    this.selectedColumns.push(`${fn}(${source}) AS ${name}`);
    return this;
  }

  // an alias as it goes into the SQL: camelCase in the code, snake_case in the SQL, and back to camelCase in the rows
  private aliasName(alias: string, call: string): string {
    const name = this.hydrator.camelToSnakeCase(String(alias));
    if (!QueryBuilder.ALIAS_NAME.test(name)) {
      throw new LakesError(`LakesORM: ${call}: '${alias}' is not a valid alias: use letters, digits and _ only`);
    }
    // a row key with the name of an encrypted column would be decrypted as that column
    if (this.encryptedColumns.includes(name) || this.encryptedIds.includes(name)) {
      throw new LakesError(`LakesORM: ${call}: the alias '${alias}' is the name of an encrypted column of ${this.tableName}: choose another name`);
    }
    return name;
  }

  // the column of this table a name points at (users.email or email on users), or null for another table's column
  private columnOfThisTable(sqlColumn: string): string | null {
    const dot = sqlColumn.lastIndexOf('.');
    if (dot === -1) return sqlColumn;
    return sqlColumn.slice(0, dot) === this.tableName ? sqlColumn.slice(dot + 1) : null;
  }

  // the values of aliases read back: numbers for COUNT/SUM/AVG (pg sends them as text), decrypted values for encrypted columns
  private readAliases(rows: Record<string, unknown>[]): Record<string, unknown>[] {
    if (this.aliasReaders.size === 0) return rows;

    return rows.map((row) => {
      const read = { ...row };
      for (const [name, reader] of this.aliasReaders) {
        const value = read[name];
        if (value == null) continue;
        if (reader === 'number') read[name] = Number(value);
        else if (reader === 'value') read[name] = LakesCrypto.decryptColumn(value);
        else read[name] = LakesCrypto.decryptId(value);
      }
      return read;
    });
  }

  /**
   * The keys left out of the rows: the hidden columns of this table and of the joined ones, and the
   * aliases of hidden columns (select('users.password as pw'), selectMax('password', 'pw')), less what
   * makeVisible() names. A joined table's hidden column is left out by its name, the key it comes back
   * under, unless select() takes that name from a table that does not hide it ('orders.note').
   */
  protected override hiddenInRows(): string[] {
    const byTable = new Map<string, string[]>([[this.tableName, this.hiddenColumns], ...this.joinedHidden]);
    const hiddenIn = (table: string | undefined, column: string) => (byTable.get(table ?? this.tableName) ?? []).includes(column);
    const visible = (column: string) => this.visibleColumns.includes(column);

    const hidden = new Set([...byTable.values()].flat().filter((column) => !visible(column)));

    for (const entry of this.selectedColumns) {
      const match = QueryBuilder.SELECTED.exec(entry);
      if (!match) continue;
      const [, table, column, alias] = match as unknown as [string, string | undefined, string, string | undefined];
      if (column === '*') continue;

      if (alias) {
        // an alias carries the value of its column: hidden with it, shown with it
        if (hiddenIn(table, column) && !visible(column) && !visible(alias)) hidden.add(alias);
        else hidden.delete(alias);
      } else if (table && !hiddenIn(table, column)) {
        // 'orders.note' asked by name, from a table that shows it: another table hiding a note does not remove it
        hidden.delete(column);
      }
    }

    return [...hidden];
  }

  // an entry of selectedColumns: users.email, email, users.email AS contact, MIN(users.price) AS cheapest
  private static readonly SELECTED = /^(?:(?:MIN|MAX)\()?(?:([A-Za-z_][A-Za-z0-9_]*)\.)?([A-Za-z_][A-Za-z0-9_]*|\*)\)?(?: AS ([A-Za-z_][A-Za-z0-9_]*))?$/;

  /**
   * Put hidden columns back in the rows of this query, for the one place that needs them:
   * `userTable.where('email', email).makeVisible('password').first()`.
   */
  override makeVisible(...columns: ColumnNames<T>[]): this {
    return super.makeVisible(...columns);
  }

  // Select all columns
  selectAll(): this {
    this.selectedColumns = ['*'];
    return this;
  }

  /**
   * WHERE column operator value, joined to the other conditions by AND; the value is sent as a parameter.
   * where('status', 'paid') means where('status', '=', 'paid'). The column may carry its table ('orders.id').
   */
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

  /** WHERE column IN (...), each value a parameter; an empty list matches no row. */
  whereIn<K extends QualifiedColumn<T>>(column: K, values: QualifiedType<T, K>[]):this{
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
  // an alias of select(), selectSum() and the others can be ordered on too: orderBy('revenue', 'DESC')
  orderBy<K extends QualifiedColumn<T> | (keyof NonNullable<this['__aliases']> & string)>(
    column: K,
    direction: 'ASC' | 'DESC' = 'ASC'
  ): this {
    this.orderByColumns.push({ column: this.hydrator.sqlName(column), direction: this.hydrator.sqlDirection(direction) });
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
    this.limitValue = this.hydrator.sqlCount(count, 'limit');
    return this;
  }

  // Offset for pagination
  offset(count: number): this {
    this.offsetValue = this.hydrator.sqlCount(count, 'offset');
    return this;
  }

  // other name for offset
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
      c.column = this.hydrator.camelToSnakeCase(c.column);

      if (c.operator === 'IS NULL' || c.operator === 'IS NOT NULL') {
        return `${c.column} ${c.operator}`;
      }

      return `${c.column} ${c.operator} $${this.whereParams[i]}`;
    });

    return [...conditions, ...this.conditions].join(' AND ');
  }

  // update() and delete() without a condition would change every row of the table
  private checkFiltered(statement: 'update' | 'delete'): void {
    if (this.whereConditionsSql() === '') {
      const builder = statement === 'update' ? 'updateQuery().set(...)' : 'deleteQuery()';
      throw new LakesError(`LakesORM: ${statement}() without where() would change every row of ${this.tableName}; use ${builder}.all() if that is meant`);
    }
  }

  // the WHERE clause, with its leading space; '' without conditions
  protected whereClause(): string {
    const conditions = this.whereConditionsSql();

    return conditions ? ` WHERE ${conditions}` : '';
  }

  // the values of the WHERE placeholders
  protected whereValues(): unknown[] {
    return [...this.params];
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
    const snake = this.hydrator.sqlName(column);

    return snake.includes('.') ? snake : `${table}.${snake}`;
  }

  /**
   * UPDATE the rows this query matches and return them:
   * `DB.table<User>('users').where('id', 1).update({ role: 'admin' })`.
   * Values are sent as parameters; `column('users.credit')` copies a column instead.
   * Without where() it throws, rather than update every row: `updateQuery().set(...).all()` does that.
   */
  async update(values: UpdateValues<O, T>): Promise<O[]> {
    const rows = await this.connection.rows<O>(this.buildUpdate(values as Record<string, unknown>));

    return this.hydrator.hydrate(rows) as O[];
  }

  /** The SQL and parameters update() runs. */
  buildUpdate(values: Record<string, unknown>, everyRow: boolean = false): BuiltQuery {
    const through = this.writeJoins('update');
    if (!everyRow) this.checkFiltered('update');
    const params = [...this.whereValues()];
    const plain: Record<string, unknown> = {};
    const sets: string[] = [];

    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) continue;
      if (value instanceof ColumnRef) {
        sets.push(`${this.hydrator.camelToSnakeCase(key)} = ${this.qualify(value.name, this.tableName)}`);
      } else {
        plain[key] = value;
      }
    }

    // encrypted columns and ids are encrypted as in any other write
    for (const [column, value] of Object.entries(this.hydrator.convertKeysToSnakeCase(plain))) {
      params.push(value);
      sets.push(`${column} = $${params.length}`);
    }

    if (sets.length === 0) {
      throw new LakesError("LakesORM: update() needs at least one column to set");
    }
    // updated_at is set by the database unless the values set it themselves
    if (this.touchesUpdatedAt && values.updatedAt === undefined) sets.push(`updated_at = ${this.dialect.now()}`);

    const conditions = [...through.conditions, ...[this.whereConditionsSql()].filter(Boolean)];

    let sql = `UPDATE ${this.tableName} SET ${sets.join(', ')}`;
    if (through.tables.length > 0) sql += ` FROM ${through.tables.join(', ')}`;
    if (conditions.length > 0) sql += ` WHERE ${conditions.join(' AND ')}`;

    return { sql: `${sql} RETURNING ${this.dialect.returningAll(this.tableName)}`, params };
  }

  /**
   * DELETE the rows this query matches and return how many went:
   * `DB.table('sessions').where('userId', 1).delete()`.
   * Without where() it throws, rather than delete every row: `deleteQuery().all()` does that.
   */
  async delete(): Promise<number> {
    const query = this.buildDelete();
    const result = await this.connection.sendQuery(query.sql, query.params) as { rowCount?: number | null };

    return result.rowCount ?? 0;
  }

  /** The SQL and parameters delete() runs. */
  buildDelete(everyRow: boolean = false): BuiltQuery {
    const through = this.writeJoins('delete');
    if (!everyRow) this.checkFiltered('delete');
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
    let columns = this.selectedColumns.length > 0 ? this.selectedColumns.join(', ') : '*';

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

    // GROUP BY clause
    if (this.groupByColumns.length > 0) {
      parts.push(` GROUP BY ${this.groupByColumns.join(', ')}`);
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

    // FOR UPDATE / FOR SHARE (nothing on SQLite)
    parts.push(this.lockSql());

    return {
      sql: parts.join(''),
      params: this.whereValues()
    };
  }

  /**
   * The number of rows the query matches (SELECT COUNT(*) with the same joins and conditions; select(),
   * order, limit and offset are ignored). With groupBy(), the number of groups.
   */
  async count(): Promise<number> {
    const parts: string[] = [];

    parts.push(`SELECT COUNT(*)`);

    // FROM clause
    parts.push(` FROM ${this.tableName}`);

    // JOIN clauses
    if (this.joins.length > 0) {
      parts.push(' ' + this.joins.join(' '));
    }

    // WHERE clause
    parts.push(this.whereClause());

    // with groupBy(), the number of groups: each group is one row of the query; with a lock, the rows are
    // locked in a subquery (PostgreSQL takes no FOR UPDATE with COUNT), and counted outside it
    const lock = this.lockSql();
    const sql = this.groupByColumns.length > 0
      ? `SELECT COUNT(*) FROM (SELECT 1${parts.slice(1).join('')} GROUP BY ${this.groupByColumns.join(', ')}) AS lakes_groups`
      : lock
        ? `SELECT COUNT(*) FROM (SELECT 1${parts.slice(1).join('')}${lock}) AS lakes_locked`
        : parts.join('');

    const query : BuiltQuery =  {
      sql,
      params: this.whereValues()
    };

    // the row's one column: { count: "5" } (PostgreSQL, as a string), { "COUNT(*)": 5 } (SQLite)
    const data = await this.readFirstRow(query) as Record<string, string | number>;

    return Number(Object.values(data)[0]);
  }

  /**
   * Run this SELECT on the write database (DATABASE_URL, or the writes of database-config.ts) instead of a read replica: for a read
   * that must see a write made just before, which a replica may not have received yet.
   * Without read replicas (database-config.ts), every query already runs there.
   *
   *   await userTable.create({ email });
   *   const user = await userTable.selectQuery().usePrimary().where('email', email).first();
   */
  usePrimary(): this
  {
    this.onPrimary = true;
    return this;
  }

  /**
   * Lock the rows the SELECT reads until the transaction ends (FOR UPDATE): no other transaction can change, delete
   * or lock them meanwhile; one that tries waits for the COMMIT, then sees the new values. For "read, then write":
   *
   *   await DB.transaction(async () => {
   *     const item = await stockTable.where('sku', sku).lockForUpdate().first();
   *     await stockTable.where('sku', sku).update({ quantity: item!.quantity - 1 });
   *   });
   *
   * Only inside a transaction (else a LakesError: the lock would end with the query). `noWait` fails at once when
   * a row is held, `skipLocked` leaves the held rows out; with joins, only this table's rows are locked unless
   * `of` names the tables. On SQLite nothing is added: a transaction already holds the whole database for writing.
   */
  lockForUpdate(options: LockOptions = {}): this
  {
    return this.lock('update', options);
  }

  /**
   * Lock the rows the SELECT reads against changes until the transaction ends (FOR SHARE): others can still read
   * them and share-lock them, but nobody can change or delete them. For rows a write depends on (the order a new
   * line belongs to). Same rules and options as lockForUpdate().
   */
  sharedLock(options: LockOptions = {}): this
  {
    return this.lock('share', options);
  }

  private lock(mode: LockMode, options: LockOptions): this
  {
    const call = mode === 'update' ? 'lockForUpdate()' : 'sharedLock()';

    if (options.noWait && options.skipLocked) {
      throw new LakesError(`LakesORM: ${call}: give noWait or skipLocked, not both: noWait fails when a row is locked, skipLocked leaves it out`);
    }
    for (const table of options.of ?? []) this.hydrator.sqlName(table, 'table');

    this.rowLock = { mode, options };
    return this;
  }

  // the lock clause of the SELECT, from the dialect: empty without a lock, and on SQLite
  private lockSql(): string
  {
    if (!this.rowLock) return '';

    const { mode, options } = this.rowLock;
    const call = mode === 'update' ? 'lockForUpdate()' : 'sharedLock()';

    // a lock is on rows; these give groups or values computed over rows
    if (this.groupByColumns.length > 0 || this.aggregated) {
      throw new LakesError(
        `LakesORM: ${call} can't be used with groupBy() or selectCount()/selectSum()/selectAvg()/selectMin()/selectMax(): `
        + `a lock is on rows, these give groups. Lock the rows in a query of their own first, in the same transaction`
      );
    }

    const lock: RowLock = {
      mode,
      noWait: options.noWait === true,
      skipLocked: options.skipLocked === true,
      // with joins, this table's rows only: PostgreSQL refuses to lock the nullable side of a LEFT JOIN
      of: options.of?.length
        ? options.of.map((table) => this.hydrator.sqlName(table, 'table'))
        : this.joins.length > 0 ? [this.tableName] : [],
    };

    return this.dialect.lockClause(lock);
  }

  // a lock holds until the transaction ends: outside one it would end with the query
  private checkLockInTransaction(): void
  {
    if (!this.rowLock || LakesPool.inTransaction()) return;

    const call = this.rowLock.mode === 'update' ? 'lockForUpdate()' : 'sharedLock()';
    throw new LakesError(
      `LakesORM: ${call} locks rows until the transaction ends, and no transaction is open here, so the lock would end `
      + `with the query. Run it inside DB.transaction(async () => { ... }), or after DB.beginTransaction()`
    );
  }

  // the rows of a SELECT of this builder: on a read replica, unless usePrimary() or a row lock (on the write database,
  // in the open transaction)
  private readRows<R>(query: BuiltQuery): Promise<R[]>
  {
    this.checkLockInTransaction();
    return this.connection.readRows<R>(query, { primary: this.onPrimary || this.rowLock !== null });
  }

  // the first row of a SELECT of this builder, or null; same database as readRows()
  private async readFirstRow<R>(query: BuiltQuery): Promise<R | null>
  {
    const rows = await this.readRows<R>(query);
    return rows[0] ?? null;
  }

  // run the SELECT: the rows, camelCase and decrypted; their type has the keys of the aliases too
  async execute<Q extends this>(this: Q): Promise<AliasedRow<T, Q>[]>
  {
    const query =  this.build();

    const rows = this.readAliases(await this.readRows<Record<string, unknown>>(query));

    return this.hydrator.hydrateAll(rows) as AliasedRow<T, Q>[];
  }

  /** The rows of the SELECT: the same as execute(). `userTable.where('role', 'admin').get()` */
  async get<Q extends this>(this: Q): Promise<AliasedRow<T, Q>[]>
  {
    return this.execute();
  }

  // the first row, or null
  async first<Q extends this>(this: Q): Promise<AliasedRow<T, Q> | null>
  {
    const rows = await this.limit(1).execute();

    return rows[0] ?? null;
  }

  // the first row, or a LakesError when there is none
  async firstOrFail<Q extends this>(this: Q): Promise<AliasedRow<T, Q>>
  {
    const row = await this.first();

    if (row == null) {
      throw new LakesError(`No query results for table [${this.tableName}]`);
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
    const query = this.select(column);
    const key = column.slice(column.lastIndexOf('.') + 1) as keyof T;

    // its values would come back without their key: say how to ask for them
    if (query.hiddenInRows().includes(this.hydrator.camelToSnakeCase(String(key)))) {
      throw new LakesError(`LakesORM: pluck('${column}'): ${column} is a hidden column; add makeVisible('${String(key)}') to read it`);
    }
    const rows = await query.execute();

    return rows.map((row) => (row as Record<PropertyKey, unknown>)[key] as QualifiedType<T, K>);
  }
}