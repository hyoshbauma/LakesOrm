// query-schema.ts
// The schema builders migrations use: CreateTableBuilder (CREATE TABLE), AlterTableBuilder (ALTER TABLE)
// and DeleteTableBuilder (DROP TABLE), and sqlType() for a column type DataType does not list.
import type { BuiltQuery, ColumnType, IndexDefinition } from "../interfaces/structure";
import type { AnySchema, ColumnNames, DataType, defaultFn, foreignKeyAction } from "../types/type-db";
import { BuilderCore } from "../abstracts/builder-core";
import { LakesError } from "../tools/lakes-error";
import { naming } from "../hydrator/lakes-naming";

/**
 * A column type that DataType does not list (an enum or a domain of the project, an extension's type,
 * an array): `.addColumn('mood', sqlType('mood'))`. The text goes into the SQL as it is: a type name,
 * with letters, digits, _ , spaces, quotes, dots, parentheses, commas and [] only.
 */
export function sqlType(type: string): DataType {
  if (!/^[A-Za-z_"][A-Za-z0-9_ ".(),\[\]]*$/.test(type)) {
    throw new LakesError(`LakesORM: '${type}' is not a column type sqlType() takes: give a type name, such as mood, "Status", integer[] or numeric(10,2)`);
  }
  return type as DataType;
}

// CREATE TABLE, with typed column names (T) and indexes
// S: the project's DatabaseSchema (src/database/lakes/interfaces/schema.ts), which foreignKey.table is checked against
export class CreateTableBuilder<T extends object, S extends object = AnySchema> extends BuilderCore {
  protected tableName: string;
  protected columns: ColumnType[] = [];
  protected indexes: IndexDefinition<T>[] = [];
  // the columns of addPrimaryKeys()
  protected primaryKeys: ColumnNames<T>[] = [];

  // the table name as written: userTable passes its pluralized tableName
  constructor(table: string,) {
    super();
    this.tableName = this.hydrator.camelToSnakeCase(table);
  }

  /**
   * Adds a column: its name, its type, and its constraints (nullable unless `nullable: false`, primary key,
   * unique, a default value or function, a foreign key to a table of S).
   */
  public addColumn(
    name: ColumnNames<T>, 
    type: DataType, 
    constraints?: 
    { 
      nullable?: boolean; 
      primaryKey?: boolean; 
      unique?: boolean; 
      default?: string |number; 
      defaultFn?: defaultFn; 
      foreignKey? : 
      {
        // a table of S, the DatabaseSchema the migration gives: createTable<DatabaseSchema>()
        table : keyof S & string, 
        column : string, 
        onDelete?: foreignKeyAction, 
        onUpdate?: foreignKeyAction 
      }
    },
  ): this {
    this.columns.push({
      name,
      type,
      nullable: constraints?.nullable ?? true,
      primaryKey: constraints?.primaryKey ?? false,
      unique: constraints?.unique ?? false,
      defaultValue: constraints?.default ?? constraints?.defaultFn,
      references: constraints?.foreignKey ? 
      { 
        table: constraints!.foreignKey!.table, 
        column: constraints!.foreignKey!.column, 
        onUpdate: constraints?.foreignKey.onUpdate,
        onDelete: constraints?.foreignKey.onDelete
      } : undefined
    });
    return this;
  }

  /**
  * Adds a column that is explicitly generated based on others.
  * @param name The name of the generated column.
  * @param type The data type of the generated column.
  * @param dependsOn An array of names of columns it depends on.
  * @param expression The formula to calculate the value (e.g., "A * 2 + B").
  */
  public addGeneratedColumn(
    name: ColumnNames<T>,
    type: DataType,
    dependsOn: ColumnNames<T>[],
    expression: string
  ): this {
    this.columns.push({
        name,
        type,
        nullable: false,
        primaryKey: false,
        unique: false,
        isGenerated: {
          dependsOn, 
          expression
        },
    });

    return this;
  }

  /** Adds an index on columns of the table: CREATE INDEX IF NOT EXISTS, after the table. */
  addIndex(indexName: string, columns: ColumnNames<T>[]): this {
    this.indexes.push({ name: indexName, columns });
    return this;
  }

  /**
   * A primary key made of several columns (a composite key), written after the columns as
   * `PRIMARY KEY ("order_id", "product_id")`: `.addPrimaryKeys('orderId', 'productId')`.
   * `primaryKey: true` is for a single column; it can't be used on several columns, nor with this.
   */
  addPrimaryKeys(...columns: ColumnNames<T>[]): this {
    if (this.primaryKeys.length) {
      throw new LakesError(`LakesORM: addPrimaryKeys() is called more than once for '${this.tableName}': a table has one primary key, pass all its columns in one call.`);
    }
    if (columns.length < 2) {
      throw new LakesError(`LakesORM: addPrimaryKeys() on '${this.tableName}' needs at least two columns: for a single column, use addColumn(name, type, { primaryKey: true }).`);
    }
    if (new Set(columns.map(col => this.hydrator.sqlName(col))).size !== columns.length) {
      throw new LakesError(`LakesORM: addPrimaryKeys() on '${this.tableName}' names a column more than once.`);
    }
    this.primaryKeys = [...columns];
    return this;
  }

  /**
   * The table-level `PRIMARY KEY (...)` of addPrimaryKeys(), or null. Throws when the table would
   * have more than one primary key: `primaryKey: true` on several columns, or with addPrimaryKeys().
   * `known`: the columns must be among the added ones (CREATE TABLE).
   */
  protected compositePrimaryKey(known: boolean): string | null {
    const inline = this.columns.filter(col => col.primaryKey).map(col => String(col.name));

    if (inline.length > 1) {
      throw new LakesError(`LakesORM: '${this.tableName}' has primaryKey: true on several columns (${inline.join(', ')}): a table has one primary key; for a key made of several columns, use .addPrimaryKeys(${inline.map(name => `'${name}'`).join(', ')}).`);
    }
    if (inline.length && this.primaryKeys.length) {
      throw new LakesError(`LakesORM: '${this.tableName}' has primaryKey: true on '${inline[0]}' and addPrimaryKeys(): a table has one primary key; keep only one of them.`);
    }
    if (!this.primaryKeys.length) return null;

    const added = new Set(this.columns.map(col => this.hydrator.sqlName(col.name)));
    const names = this.primaryKeys.map(col => this.hydrator.sqlName(col));
    const missing = names.filter(name => !added.has(name));
    if (known && missing.length) {
      throw new LakesError(`LakesORM: addPrimaryKeys() on '${this.tableName}' names ${missing.join(', ')}, which is not a column of the table: add it with addColumn() first.`);
    }

    return `PRIMARY KEY (${names.map(name => `"${name}"`).join(', ')})`;
  }

  /** The CREATE TABLE statement, then its CREATE INDEX statements. Throws a LakesError without any column. */
  build(): BuiltQuery {
    if (this.columns.length === 0) {
      throw new LakesError(`Cannot generate CREATE TABLE for '${this.tableName}' without columns.`);
    }

    const composite = this.compositePrimaryKey(true);

    const columnDefs = this.columns.map(col => {
      const parts = [`"${this.hydrator.camelToSnakeCase(col.name)}"`, col.type];
      
      // Primary key and Unique Constraint (the key of addPrimaryKeys() goes after the columns)
      if (col.primaryKey) parts.push('PRIMARY KEY');
      if (!col.nullable && !col.primaryKey) parts.push('NOT NULL');
      if (col.unique) parts.push('UNIQUE');
      if (col.defaultValue !== undefined) parts.push(`DEFAULT ${col.defaultValue}`);

      // Foreign Key Constraint
      // References for the Foreign key
      if(col.references !== undefined ) {
        let sql: string = ` REFERENCES ${naming.toTableName(this.hydrator.sqlName(col.references.table, 'table'))} ("${this.hydrator.sqlName(col.references.column)}")`
        if (col.references.onDelete) sql += ` ON DELETE ${col.references.onDelete}`;
        if (col.references.onUpdate) sql += ` ON UPDATE ${col.references.onUpdate}`;
        parts.push(sql)
      } 

      // Generated column check
      if(col.isGenerated !==undefined){
        let sql: string = ` GENERATED ALWAYS AS (${col.isGenerated.expression}) `;
        parts.push(sql)
      }
      
      return parts.join(' ');
    });

    if (composite) columnDefs.push(composite);

    const tableSql : string = `CREATE TABLE "${this.hydrator.camelToSnakeCase(this.tableName)}" (\n  ${columnDefs.join(',\n  ')}  \n);`;

    const indexSql = this.indexes.map(idx => {
      const cols = idx.columns.map(c => `"${c}"`).join(', ');
      return `CREATE INDEX IF NOT EXISTS "${idx.name}" ON "${this.tableName}" (${this.hydrator.camelToSnakeCase(cols)});`;
    }).join('\n');

    return {
      sql: indexSql ? `${tableSql} \n ${indexSql}` : tableSql,
      params: []
    };
  }

  // run the CREATE TABLE (and CREATE INDEX) statements
  execute<T>(): Promise<T | null> {
    return this.connection.firstRow(this.build());
  }
}


// DROP TABLE IF EXISTS ... CASCADE: what a migration's down() runs
export class DeleteTableBuilder extends BuilderCore {
  protected tableName: string;

  // the table name is checked for SQL
  constructor(table: string) {
    super();
    this.tableName = this.hydrator.sqlName(table, 'table');
  }

  /** The DROP TABLE statement; it never takes parameters. */
  build(): BuiltQuery {
    return {
      sql: `DROP TABLE IF EXISTS ${this.tableName} CASCADE`,
      params: []
    };
  }

  // run the DROP TABLE
  execute<T>(): Promise<T | null> {
    return this.connection.firstRow(this.build());
  }
}

/**
 * ALTER TABLE: the columns added with addColumn() / addGeneratedColumn(), the ones dropColumn() removes,
 * a key of addPrimaryKeys(), and indexes, in one statement. S is checked as in CreateTableBuilder.
 */
export class AlterTableBuilder<T extends object, S extends object = AnySchema> extends CreateTableBuilder<T, S> {
  protected override tableName: string;
  protected override columns: ColumnType[] = [];
  private columnsDrop: string[] = [];
  protected override indexes: IndexDefinition<T>[] = [];

  // the table name as written (the model's tableName)
  constructor(table: string,) {
    super(table);
    this.tableName = this.hydrator.camelToSnakeCase(table);
  }

  /** Drops a column of the table (DROP COLUMN, in the same ALTER TABLE). */
  public dropColumn(
    name: string
  ): this {
    this.columnsDrop.push(name);
    return this;
  }

  /**
   * The ALTER TABLE statement (ADD COLUMN ..., DROP COLUMN ...), then its CREATE INDEX statements;
   * only the indexes when nothing is added or dropped.
   */
  public override build(): BuiltQuery {

    // the key may name columns the table already has
    const composite = this.compositePrimaryKey(false);

    const columnAddDefs = this.columns.map(col => {
      const parts = [`ADD COLUMN "${this.hydrator.camelToSnakeCase(col.name)}"`, col.type];
      
      if (col.primaryKey) parts.push('PRIMARY KEY');
      if (!col.nullable && !col.primaryKey) parts.push('NOT NULL');
      if (col.unique) parts.push('UNIQUE');
      if (col.defaultValue !== undefined) parts.push(`DEFAULT ${col.defaultValue}`);
      // references
      if(col.references !== undefined ) {
        let sql: string = ` REFERENCES ${naming.toTableName(this.hydrator.sqlName(col.references.table, 'table'))} ("${this.hydrator.sqlName(col.references.column)}")`
        if (col.references.onDelete) sql += ` ON DELETE ${col.references.onDelete}`;
        if (col.references.onUpdate) sql += ` ON UPDATE ${col.references.onUpdate}`;
        parts.push (sql)
      } 
      
      // Generated column check
      if(col.isGenerated !==undefined){
        let sql: string = ` GENERATED ALWAYS AS (${col.isGenerated.expression}) `;
        parts.push(sql)
      }

      return parts.join(' ');
    });

    if (composite) columnAddDefs.push(`ADD ${composite}`);

    const columnDropDefs = this.columnsDrop.map(col => {
      const parts = [`DROP COLUMN "${this.hydrator.camelToSnakeCase(col)}"`,];
      return parts.join(' ');
    });

    const addKey : string = columnAddDefs.length ? ' ' : '';
    const addComma : string = this.columnsDrop.length ?  (columnAddDefs.length ?  ', \n' : ' ') : '';

    // nothing to add or drop: only the indexes are emitted
    let tableSql = (columnAddDefs.length || this.columnsDrop.length)
      ? `ALTER TABLE ${this.tableName}${addKey}${columnAddDefs.join(',\n')}${addComma}${columnDropDefs.join(',\n')};`.trim()
      : '';

    const indexSql = this.indexes.map(idx => {
      const cols = idx.columns.map(c => `"${c}"`).join(', ');
      return `CREATE INDEX IF NOT EXISTS "${idx.name}" ON "${this.tableName}" (${this.hydrator.camelToSnakeCase(cols)});`;
    }).join('\n');

    return {
      sql: indexSql ? `${tableSql} \n ${indexSql}`.trim() : tableSql,
      params: []
    };
  }
  
  // run the ALTER TABLE (and CREATE INDEX) statements
  override execute<T>(): Promise<T | null> {
    return this.connection.firstRow(this.build());
  }
}