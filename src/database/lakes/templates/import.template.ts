import { Injectable } from "../../../../container";
import type { DbColumn, DbConstraint, DbEnum, DbSchema, DbTable, ImportedTable, ImportOptions, ImportPlan } from "../interfaces/introspection";
import type { TableSchema } from "../interfaces/structure";
import { lakesTablePath, lakesTableMigrationPath } from "../tools/files-location";
import { LakesError } from "../tools/lakes-error";
import { lakesLogger } from "../tools/lakes-logger";
import { naming } from "../hydrator/lakes-naming";
import { ToolLakesService } from "../tools/tools.service";

// the schema the importer reads (LakesIntrospector): foreign keys to other schemas are written as SQL
const SCHEMA = 'public';

// LakesORM's own tables, never imported
const MIGRATION_TABLES = new Set(['schema_migrations', 'schema_migrations_lock']);

// the names the generated files import: a table class can't take one of them
const RESERVED = new Set(['BaseModel', 'Injectable', 'Singleton', 'DB', 'AbstractMigration', 'DatabaseSchema', 'ColumnNames', 'Migration', 'sqlType']);

// a name a TypeScript identifier and an unquoted SQL name can both be
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

// format_type() of PostgreSQL -> the DataType of addColumn()
const TYPES: Record<string, string> = {
  'integer': 'INT', 'smallint': 'SMALLINT', 'bigint': 'BIGINT', 'real': 'REAL', 'double precision': 'DOUBLE PRECISION',
  'numeric': 'NUMERIC', 'text': 'TEXT', 'character varying': 'VARCHAR', 'character': 'CHAR', 'uuid': 'UUID',
  'boolean': 'BOOLEAN', 'date': 'DATE', 'timestamp without time zone': 'TIMESTAMP',
  'timestamp with time zone': 'TIMESTAMP WITH TIME ZONE', 'time without time zone': 'TIME',
  'time with time zone': 'TIME WITH TIME ZONE', 'interval': 'INTERVAL', 'json': 'JSON', 'jsonb': 'JSONB',
  'bytea': 'BYTEA', 'money': 'MONEY', 'inet': 'INET', 'cidr': 'CIDR', 'macaddr': 'MACADDR', 'xml': 'XML', 'tsvector': 'TSVECTOR',
};

// pg_type.typname -> the TypeScript type pg gives back
const TS_TYPES: Record<string, string> = {
  int2: 'number', int4: 'number', float4: 'number', float8: 'number', oid: 'number',
  // pg returns bigint and numeric as strings: they may not fit in a number
  int8: 'string', numeric: 'string', money: 'string',
  bool: 'boolean', date: 'Date', timestamp: 'Date', timestamptz: 'Date',
  json: 'unknown', jsonb: 'unknown', bytea: 'Buffer',
};

// pg_type.typname of a column filled by a sequence (nextval) -> the SERIAL type that makes one
const SERIALS: Record<string, string> = { int2: 'SMALLSERIAL', int4: 'SERIAL', int8: 'BIGSERIAL' };

// confdeltype / confupdtype -> the foreignKeyAction of addColumn(); 'a' (no action) is left out
const ACTIONS: Record<string, string> = { r: 'RESTRICT', c: 'CASCADE', n: 'SET NULL', d: 'SET DEFAULT' };

// a column default PostgreSQL shows -> the defaultFn of addColumn()
const DEFAULT_FNS: Record<string, string> = {
  'now()': 'NOW()', 'current_timestamp': 'NOW()', 'current_date': 'CURRENT_DATE',
  'gen_random_uuid()': 'gen_random_uuid()', 'uuidv7()': 'uuidv7()',
};

/** "name" for the SQL of the generated migrations. */
const quoteName = (name: string) => `"${name.replaceAll('"', '""')}"`;
/** 'text' for the SQL of the generated migrations. */
const quoteText = (text: string) => `'${text.replaceAll("'", "''")}'`;
/** a string in the generated TypeScript */
const js = (text: string) => JSON.stringify(text);
/** a string type in the generated TypeScript: 'draft' */
const tsLiteral = (text: string) => `'${text.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;

/**
 * `lakes database --import`: turns the tables PostgreSQL's catalog describes (LakesIntrospector) into
 * the files `table -c` makes, with their columns filled in: a model with its interface, and a migration
 * that creates the table as it is. The migrations are ordered by foreign key, so that they also build
 * a new database; what createTable() can't write goes in as SQL (DB.rawQuery()).
 */
@Injectable()
export class ImportTemplate {

  /** @param toolServices names and migration timestamps */
  constructor(protected toolServices: ToolLakesService) {}

  /**
   * The key of a table, in camelCase and singular as table -c makes it: users -> user,
   * order_items -> orderItem, categories -> category, statuses -> status, person -> person (the model keeps
   * the real SQL name); null when the name can't be one.
   */
  static tableKey(table: string): string | null {
    // only the last word is plural: order_items -> order_item
    const at = table.lastIndexOf('_') + 1;
    const singular = table.slice(0, at) + naming.singular(table.slice(at));
    // snake_case: words of lowercase letters and digits joined by single _ (not order__item, item_)
    if (!/^[a-z][a-z0-9]*(_[a-z0-9]+)*$/.test(singular)) return null;
    const key = naming.toCamel(singular);
    // the SQL table must come back from the key: naming.toTableName(key)
    return naming.toSnake(key) === singular ? key : null;
  }

  /** The name of the migration that creates an imported table: its SQL name, as table -c names its migrations. */
  static migrationName(table: ImportedTable): string {
    return table.table.name;
  }

  /**
   * What to write for the tables of `schema`: the tables the project already has (`existing`, from its model files), LakesORM's
   * own and the ones whose files are already there (`fileExists`) are left out. Migration times are the
   * seconds before `now`, one each, skipping the ones in `used`.
   */
  plan(schema: DbSchema, existing: TableSchema[], options: ImportOptions & { used?: Set<string>; now?: Date; fileExists?: Set<string> } = {}): ImportPlan {
    const skipped: ImportPlan['skipped'] = [];
    const warnings: string[] = [];

    if (options.tables?.length) {
      const unknown = options.tables.filter((name) => !schema.tables.some((t) => t.name === name));
      if (unknown.length) {
        throw new LakesError(`no table named ${unknown.join(', ')} in the ${SCHEMA} schema of the database; --tables takes the SQL names of the tables, separated by commas`);
      }
    }

    // the tables the project already has: their SQL name (naming.toTableName(), as table -c makes it) -> key
    const known = new Map<string, { key: string; order: number }>();
    for (const table of existing) known.set(naming.toTableName(table.name), { key: table.name, order: -1 });
    const keys = new Set(existing.map((t) => t.name));
    const classes = new Set(existing.map((t) => t.class));

    const chosen: { table: DbTable; key: string; className: string }[] = [];
    for (const table of schema.tables) {
      if (options.tables?.length && !options.tables.includes(table.name)) continue;
      const skip = (reason: string) => skipped.push({ table: table.name, reason });

      if (MIGRATION_TABLES.has(table.name)) { skip("LakesORM's migration table"); continue; }
      if (known.has(table.name)) { skip('already in the project (tables/)'); continue; }

      const key = ImportTemplate.tableKey(table.name);
      if (!key) { skip('its name is not snake_case (lowercase letters, digits and single _, starting with a letter), which a model needs'); continue; }
      if (keys.has(key)) { skip(`the project already has a table named ${key}`); continue; }
      if (options.fileExists?.has(key)) { skip(`${lakesTablePath}/${naming.toFileName(key)}.ts already exists`); continue; }
      if (table.columns.length === 0) { skip('it has no columns'); continue; }

      const badColumn = table.columns.find((c) => !IDENTIFIER.test(c.name));
      if (badColumn) { skip(`column "${badColumn.name}" is not a name LakesORM can use (letters, digits and _)`); continue; }

      for (const column of table.columns) {
        if (naming.toSnake(naming.toCamel(column.name)) !== column.name) {
          warnings.push(`${table.name}.${column.name}: LakesORM writes column names in snake_case, so ${naming.toCamel(column.name)} goes into the SQL as ${naming.toSnake(naming.toCamel(column.name))}; rename the column to use it from the model`);
        }
      }

      let className = this.toolServices.capitalizeFirstLetter(key);
      if (classes.has(className) || RESERVED.has(className)) className = `${className}Record`;

      keys.add(key);
      classes.add(className);
      chosen.push({ table, key, className });
    }

    const ordered = this.orderByForeignKey(chosen);
    const times = this.timestamps(ordered.length, options.used ?? new Set(), options.now ?? new Date());

    ordered.forEach((entry, order) => known.set(entry.table.name, { key: entry.key, order }));

    const tables: ImportedTable[] = ordered.map((entry, index) => ({
      schema: { name: entry.key, class: entry.className, migration: times[index]! },
      table: entry.table,
      before: [],
      after: [],
      dropTypes: [],
      foreignKeys: new Map(),
    }));

    const enums = new Map(schema.enums.map((e) => [e.name, e]));
    const created = new Set<string>();

    tables.forEach((imported, order) => {
      const { table } = imported;

      // the enum types the table is the first to use: created before it, dropped after it
      for (const column of table.columns) {
        const name = column.typeKind === 'e' ? column.typeName : column.elementKind === 'e' ? column.elementType : null;
        const type: DbEnum | undefined = name ? enums.get(name) : undefined;
        if (type && !created.has(type.name)) {
          created.add(type.name);
          imported.before.push(`CREATE TYPE ${quoteName(type.name)} AS ENUM (${type.labels.map(quoteText).join(', ')})`);
          imported.dropTypes.push(`DROP TYPE IF EXISTS ${quoteName(type.name)}`);
        } else if (name && !type) {
          warnings.push(`${table.name}.${column.name}: its type ${column.type} is not in the ${SCHEMA} schema; create it before the migration runs on a new database`);
        }
        if (column.typeKind === 'd' || column.typeKind === 'c' || column.typeKind === 'r' || column.elementKind === 'd') {
          warnings.push(`${table.name}.${column.name}: its type ${column.type} is not created by the migration; create it before the migration runs on a new database`);
        }
      }

      // generated columns go in as SQL: addGeneratedColumn() writes neither STORED (required before
      // PostgreSQL 18) nor a nullable column, and takes no constraint
      const generated = new Set(table.columns.filter((c) => c.generated !== '').map((c) => c.name));
      for (const column of table.columns.filter((c) => c.generated !== '')) {
        imported.after.push(`ALTER TABLE ${quoteName(table.name)} ADD COLUMN ${quoteName(column.name)} ${column.type} `
          + `GENERATED ALWAYS AS (${column.defaultValue}) ${column.generated === 'v' ? 'VIRTUAL' : 'STORED'}${column.nullable ? '' : ' NOT NULL'}`);
      }

      for (const constraint of table.constraints) {
        const statement = `ALTER TABLE ${quoteName(table.name)} ADD CONSTRAINT ${quoteName(constraint.name)} ${constraint.definition}`;

        if (constraint.kind === 'p') {
          continue; // addColumn({ primaryKey: true }) or addPrimaryKeys()
        }
        if (constraint.kind === 'u' && constraint.columns.length === 1 && !generated.has(constraint.columns[0]!)) {
          continue; // addColumn({ unique: true })
        }
        if (constraint.kind !== 'f') {
          imported.after.push(statement);
          continue;
        }

        const target = constraint.foreignSchema === SCHEMA && constraint.foreignTable ? known.get(constraint.foreignTable) : undefined;
        const inline = target !== undefined
          && target.order <= order
          && naming.toTableName(target.key) === constraint.foreignTable
          && constraint.columns.length === 1
          && constraint.foreignColumns.length === 1
          && IDENTIFIER.test(constraint.foreignColumns[0]!)
          && !generated.has(constraint.columns[0]!);

        if (inline) {
          imported.foreignKeys.set(constraint.columns[0]!, {
            table: target!.key,
            column: constraint.foreignColumns[0]!,
            onDelete: ACTIONS[constraint.onDelete ?? ''],
            onUpdate: ACTIONS[constraint.onUpdate ?? ''],
          });
          continue;
        }

        // added once both tables are there: in the migration of the later one
        if (target && target.order > order) {
          tables[target.order]!.after.push(statement);
          continue;
        }
        imported.after.push(statement);
        if (!target) {
          warnings.push(`${table.name}: foreign key ${constraint.name} references ${constraint.foreignSchema}.${constraint.foreignTable}, which no migration creates; on a new database, create it before this migration runs`);
        }
      }

      for (const index of table.indexes) {
        if (!index.plain || !IDENTIFIER.test(index.name)) imported.after.push(index.definition);
      }
    });

    return { tables, skipped, warnings };
  }

  // a table after the tables its foreign keys reference; in a cycle, the first by name goes first and the
  // foreign keys back to it are added by a later migration
  private orderByForeignKey<E extends { table: DbTable }>(entries: E[]): E[] {
    const names = new Set(entries.map((e) => e.table.name));
    const needs = new Map(entries.map((e) => [e.table.name, new Set(
      e.table.constraints
        .filter((c) => c.kind === 'f' && c.foreignSchema === SCHEMA && c.foreignTable && c.foreignTable !== e.table.name && names.has(c.foreignTable))
        .map((c) => c.foreignTable!),
    )]));

    const ordered: E[] = [];
    const left = [...entries].sort((a, b) => a.table.name.localeCompare(b.table.name));
    while (left.length) {
      const placed = new Set(ordered.map((e) => e.table.name));
      const ready = left.find((e) => [...needs.get(e.table.name)!].every((name) => placed.has(name))) ?? left[0]!;
      ordered.push(ready);
      left.splice(left.indexOf(ready), 1);
    }
    return ordered;
  }

  // `count` migration times, one second apart, ending before `now`: a table made later with table -c comes after them
  private timestamps(count: number, used: Set<string>, now: Date): string[] {
    const times: string[] = [];
    let second = now.getTime() - count * 1000;
    while (times.length < count) {
      const time = this.toolServices.migrationTimestamp(new Date(second));
      if (!used.has(time) && !times.includes(time)) times.push(time);
      second += 1000;
    }
    return times;
  }

  // ---------------------------------------------------------------- columns

  /** The DataType of addColumn(), as TypeScript: 'INT', 'NUMERIC(10, 2)', sqlType('mood') */
  private dataType(column: DbColumn): string {
    if (this.isSerial(column)) return `'${SERIALS[column.typeName]}'`;

    const type = column.type;
    const sized = type.match(/^(numeric|character varying|character)\((\d+)(?:,(\d+))?\)$/);
    if (sized) {
      const base = TYPES[sized[1]!]!;
      return `'${base}(${sized[2]}${sized[3] !== undefined ? `, ${sized[3]}` : ''})'`;
    }
    if (TYPES[type]) return `'${TYPES[type]}'`;
    return `sqlType(${js(type)})`;
  }

  // a column that counts by itself: serial (a sequence's nextval()) or identity
  private isSerial(column: DbColumn): boolean {
    if (!SERIALS[column.typeName] || column.generated) return false;
    return column.identity !== '' || /^nextval\('[^']*'::regclass\)$/.test(column.defaultValue ?? '');
  }

  /** The TypeScript type of a column, as pg gives it back. */
  private tsType(column: DbColumn, enums: Map<string, DbEnum>): string {
    const single = (typeName: string | null, kind: string | null): string => {
      if (kind === 'e' && typeName && enums.get(typeName)?.labels.length) {
        return enums.get(typeName)!.labels.map(tsLiteral).join(' | ');
      }
      return TS_TYPES[typeName ?? ''] ?? 'string';
    };

    if (column.elementType) {
      const element = single(column.elementType, column.elementKind);
      return element.includes(' ') ? `(${element})[]` : `${element}[]`;
    }
    return single(column.typeName, column.typeKind);
  }

  /** The options of addColumn(): { primaryKey: true, nullable: false, defaultFn: 'NOW()', ... } */
  private columnOptions(imported: ImportedTable, column: DbColumn, primaryKey: string[], unique: Set<string>): string {
    const options: string[] = [];
    const single = primaryKey.length === 1 && primaryKey[0] === column.name;

    if (single) options.push('primaryKey: true');
    if (!column.nullable && !single) options.push('nullable: false');
    if (unique.has(column.name)) options.push('unique: true');

    if (column.defaultValue !== null && !this.isSerial(column)) {
      const fn = DEFAULT_FNS[column.defaultValue.trim().toLowerCase()];
      if (fn) options.push(`defaultFn: '${fn}'`);
      else if (/^\d+(\.\d+)?$/.test(column.defaultValue)) options.push(`default: ${column.defaultValue}`);
      else options.push(`default: ${js(column.defaultValue)}`);
    }

    const foreignKey = imported.foreignKeys.get(column.name);
    if (foreignKey) {
      const parts = [`table: '${foreignKey.table}'`, `column: '${foreignKey.column}'`];
      if (foreignKey.onDelete) parts.push(`onDelete: '${foreignKey.onDelete}'`);
      if (foreignKey.onUpdate) parts.push(`onUpdate: '${foreignKey.onUpdate}'`);
      options.push(`foreignKey: { ${parts.join(', ')} }`);
    }

    return options.length ? `, { ${options.join(', ')} }` : '';
  }

  // ---------------------------------------------------------------- files

  /** The model file: the interface of the table's columns and its BaseModel class. */
  tableContent(imported: ImportedTable, enums: DbEnum[] = []): string {
    const { table, schema } = imported;
    const enumTypes = new Map(enums.map((e) => [e.name, e]));
    const primaryKey = this.primaryKey(table);

    const fields = table.columns.map((column) => {
      const counted = this.isSerial(column) || column.generated !== '';
      const optional = column.nullable || column.defaultValue !== null || counted;
      const type = this.tsType(column, enumTypes) + (column.nullable ? ' | null' : '');
      return `  ${counted ? 'readonly ' : ''}${naming.toCamel(column.name)}${optional ? '?' : ''}: ${type};`;
    });

    const settings: string[] = [`  protected override tableName = '${table.name}';`];
    if (primaryKey.length === 1 && primaryKey[0] !== 'id') {
      settings.push(`  // the primary key column`, `  protected override primaryKey: ColumnNames<${schema.class}> = '${naming.toCamel(primaryKey[0]!)}';`);
    }
    if (!table.columns.some((c) => c.name === 'updated_at')) {
      settings.push(`  // the table has no updated_at column: updates don't set it`, `  protected override timestamps = false;`);
    }

    return `
import { BaseModel, Injectable, Singleton } from "lakesorm";
import type { ColumnNames } from "../interfaces/schema";

// These types mirror your actual database tables (read from the database by lakes database --import)
export interface ${schema.class} {
${fields.join('\n')}
}


/*
* ${schema.class} Table
*/
@Singleton
@Injectable()
export class ${schema.class}Table extends BaseModel<${schema.class}>{

${settings.join('\n')}
  // column to encrypt
  protected override encryptedColumns: ColumnNames<${schema.class}>[] = [];
  // column to hide
  protected override hidden : ColumnNames<${schema.class}>[] = [];
  // id columns to store encrypted: the id, and foreign keys that point at an encrypted id
  protected override encryptedIds: ColumnNames<${schema.class}>[] = [];

  constructor()
  {
    super('${table.name}');
  }

}
`;
  }

  // the columns of the table's primary key; none when it has no primary key
  private primaryKey(table: DbTable): string[] {
    return table.constraints.find((c: DbConstraint) => c.kind === 'p')?.columns ?? [];
  }

  /** The migration that creates the table as it is in the database. */
  migrationContent(imported: ImportedTable): string {
    const { table, schema } = imported;
    const tableClass = schema.class;
    const lakeTableClass = `${tableClass}Table`;
    const primaryKey = this.primaryKey(table);
    const unique = new Set(table.constraints.filter((c) => c.kind === 'u' && c.columns.length === 1).map((c) => c.columns[0]!));

    // generated columns are added after the table, as SQL (plan())
    const lines = table.columns.filter((column) => column.generated === '').map((column) =>
      `      .addColumn('${naming.toCamel(column.name)}', ${this.dataType(column)}${this.columnOptions(imported, column, primaryKey, unique)})`);
    if (primaryKey.length > 1) lines.push(`      .addPrimaryKeys(${primaryKey.map((c) => `'${naming.toCamel(c)}'`).join(', ')})`);
    for (const index of table.indexes) {
      if (index.plain && IDENTIFIER.test(index.name)) {
        lines.push(`      .addIndex('${index.name}', [${index.columns.map((c) => `'${naming.toCamel(c)}'`).join(', ')}])`);
      }
    }

    const create = `new ${lakeTableClass}().createTable<DatabaseSchema>()\n${lines.join('\n')}\n      .execute()`;
    const raw = (statements: string[]) => statements.map((sql) => `    await DB.rawQuery(${js(sql)});\n`).join('');

    const up = imported.before.length || imported.after.length
      ? `${raw(imported.before)}    await ${create};\n${raw(imported.after)}    return null;`
      : `    return ${create};`;
    const down = imported.dropTypes.length
      ? `    await new ${lakeTableClass}().dropTable().execute();\n${raw(imported.dropTypes)}    return null;`
      : `    return new ${lakeTableClass}().dropTable().execute();`;

    const usesRaw = imported.before.length || imported.after.length || imported.dropTypes.length;
    const usesType = lines.some((line) => line.includes('sqlType('));
    const imports = ['AbstractMigration', ...(usesRaw ? ['DB'] : []), ...(usesType ? ['sqlType'] : [])];

    return `
import { ${imports.join(', ')} } from "lakesorm";
import { ${lakeTableClass}, type ${tableClass} } from "../tables/${naming.toFileName(schema.name)}";
import type { DatabaseSchema } from "../interfaces/schema";

export class Migration implements AbstractMigration<${tableClass}> {

  protected name: string  = '${ImportTemplate.migrationName(imported)}';

  protected timestamp : number = ${schema.migration.replaceAll('_', '')};

  // Creates the table ${table.name} as it was in the database (lakes database --import)
  public async up(): Promise<${tableClass} | null> {
${up}
  }

  // Reverse your schema changes here (Rollback)
  public async down(): Promise<${tableClass} | null> {
${down}
  }
}
`;
  }

  /** Writes the model and the migration of an imported table. */
  async writeFiles(imported: ImportedTable, enums: DbEnum[] = []): Promise<void> {
    const files: [string, string][] = [
      [`${lakesTablePath}/${naming.toFileName(imported.schema.name)}.ts`, this.tableContent(imported, enums)],
      [`${lakesTableMigrationPath}/migration/${imported.schema.migration}_create_${naming.toFileName(imported.schema.name)}.ts`, this.migrationContent(imported)],
    ];

    for (const [path, content] of files) {
      try {
        await Bun.write(path, content);
      } catch (error) {
        throw new LakesError(`could not write ${path}: ${(error as Error).message}`, { cause: error });
      }
    }

    lakesLogger().info(` ++ table ${imported.table.name}: model ${imported.schema.class}Table and its migration created`);
  }
}
