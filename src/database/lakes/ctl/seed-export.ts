// seed-export.ts: `lakes seed -e`, seeds of the rows tables hold now
import { Injectable } from '../../../../container';
import type { ExportedColumn, ExportedKind, SeedDataPlan, SeedExport, SeedExportOptions } from '../interfaces/seed';
import { naming } from '../hydrator/lakes-naming';
import { LakesPool } from '../pools/lakes-pool';
import { SeedTemplate } from '../templates/seed.template';
import { LakesError } from '../tools/lakes-error';
import { lakesLogger } from '../tools/lakes-logger';
import { MigrationCtl } from './migration';
import { SeedCtl } from './seed';

// a foreign key column of a table, and the column it points at
interface ForeignKey { column: string; table: string; references: string }

// a column of the catalog (dialect.tableColumns())
interface CatalogColumn { column_name: string; type: string | null; generated: string; primary_key: boolean | number }

// a table as the export reads it
interface TableRead { table: string; columns: ExportedColumn[]; key?: string; rows: Record<string, unknown>[]; leftOut: string[] }

/**
 * `lakes seed -e [tables]`: one seed per table, `<table>-data`, holding the rows the table has now, as they are
 * stored: an encrypted column stays encrypted (no plain text in the file; running the seed needs the same
 * APP_KEY), a hashed password stays the hash. The seeds insert with `DB.table()` (no model: nothing is
 * encrypted twice, timestamps are kept) and run a table after those its foreign keys point at; a foreign key
 * to its own table, or one of a cycle, is set by UPDATEs once the rows it points at are in.
 */
@Injectable()
export class SeedExportCtl {
  /** LakesORM's own tables, never exported. */
  static readonly OWN_TABLES = [MigrationCtl.TABLE, `${MigrationCtl.TABLE}_lock`, SeedCtl.TABLE];

  // what a table or column name must look like to be exported: DB.table() writes it as it is
  private static readonly SQL_NAME = /^[a-z_][a-z0-9_]*$/;

  // values per IN (...) when --limit brings in the rows a kept row points at
  private static readonly IN_SIZE = 500;

  // the database the rows are read from
  private readonly connection = new LakesPool();

  /** @param seedTemplate writes the seed files */
  constructor(private readonly seedTemplate: SeedTemplate = new SeedTemplate()) {}

  /** How a column's values are written, from its declared type: integers exactly, DATE as its day, JSON as JSON text. */
  static kindOf(type: string | null): ExportedKind {
    const declared = (type ?? '').trim().toLowerCase();
    if (/^(tiny|small|medium|big)?int(eger)?\b|^int[248]\b|serial\b/.test(declared)) return 'integer';
    if (declared === 'date') return 'date';
    if (declared === 'json' || declared === 'jsonb') return 'json';
    return 'other';
  }

  /** Writes the seeds; what each table gave, in the order the seeds run. */
  async run(options: SeedExportOptions = {}): Promise<SeedExport[]> {
    const limit = options.limit;
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      throw new LakesError(`seed -e --limit takes a whole number of 1 or more (it is ${limit})`);
    }

    const foreignKeys = await this.foreignKeys();
    const tables = this.ordered(this.selected(foreignKeys, options.tables), foreignKeys);

    // read every table first: a file is written only when the whole export worked
    const reads = new Map<string, TableRead>();
    for (const table of tables) reads.set(table, await this.read(table, limit));
    if (limit !== undefined) await this.addReferencedRows(tables, reads, foreignKeys);

    const plans = this.plans(tables, reads, foreignKeys);
    const files = await this.seedTemplate.createDataFiles(plans.filter((plan) => plan.rows.length > 0 || plan.links.length > 0));
    return plans.map((plan) => {
      const file = files.get(plan.table);
      return file ? { table: plan.table, seed: file.seed, file: file.file, rows: plan.rows.length } : { table: plan.table, rows: 0 };
    });
  }

  // table -> its foreign key columns, for every table but LakesORM's own
  private async foreignKeys(): Promise<Map<string, ForeignKey[]>> {
    const rows = await this.connection.rows<{ table_name: string; column_name: string | null; references_table: string | null; references_column: string | null }>({
      sql: this.connection.dialect.tableReferences(), params: [],
    });
    const keys = new Map<string, ForeignKey[]>();
    for (const row of rows) {
      if (SeedExportCtl.OWN_TABLES.includes(row.table_name)) continue;
      const list = keys.get(row.table_name) ?? [];
      if (row.column_name && row.references_table && row.references_column) {
        list.push({ column: row.column_name, table: row.references_table, references: row.references_column });
      }
      keys.set(row.table_name, list);
    }
    return keys;
  }

  // the tables asked for (a SQL name, or a key: orderItem -> order_items), or every table
  private selected(foreignKeys: Map<string, ForeignKey[]>, wanted?: string[]): string[] {
    if (!wanted || wanted.length === 0) {
      if (foreignKeys.size === 0) throw new LakesError('the database has no table to export (run bun lakes migrate -u first)');
      // a name that isn't snake_case can't be written by DB.table(): left out, with a warning
      return [...foreignKeys.keys()].filter((table) => {
        if (SeedExportCtl.SQL_NAME.test(table)) return true;
        lakesLogger().warn(`LakesORM: table ${table} left out: its name isn't snake_case (letters, digits and _)`);
        return false;
      });
    }
    const names = wanted.map((name) => {
      const trimmed = name.trim();
      if (foreignKeys.has(trimmed) && SeedExportCtl.SQL_NAME.test(trimmed)) return trimmed;
      const fromKey = /^[A-Za-z][A-Za-z0-9_]*$/.test(trimmed) ? naming.toTableName(trimmed) : undefined;
      if (fromKey && foreignKeys.has(fromKey)) return fromKey;
      const known = [...foreignKeys.keys()].join(', ') || 'none';
      throw new LakesError(`no table named ${trimmed} in the database (tables: ${known})`);
    });
    return [...new Set(names)];
  }

  // parents first: a table comes after the tables it references that are exported too (a cycle: by name)
  private ordered(tables: string[], foreignKeys: Map<string, ForeignKey[]>): string[] {
    const left = [...tables].sort();
    const ordered: string[] = [];
    while (left.length > 0) {
      const ready = left.find((table) => (foreignKeys.get(table) ?? []).every((key) => key.table === table || !left.includes(key.table))) ?? left[0]!;
      ordered.push(ready);
      left.splice(left.indexOf(ready), 1);
    }
    return ordered;
  }

  // the columns of a table that can be written back, and its rows (at most `limit`, by its primary key)
  private async read(table: string, limit?: number): Promise<TableRead> {
    const catalog = await this.connection.rows<CatalogColumn>({ sql: this.connection.dialect.tableColumns(), params: [table] });
    const columns: ExportedColumn[] = [];
    const leftOut: string[] = [];
    const primary: string[] = [];

    for (const column of catalog) {
      const name = column.column_name;
      if (column.primary_key === true || Number(column.primary_key) === 1) primary.push(name);
      if (column.generated === 'computed') {
        leftOut.push(`${name} (generated: the database computes it)`);
      } else if (column.generated === 'identity') {
        leftOut.push(`${name} (GENERATED ALWAYS AS IDENTITY: the rows get new values)`);
        lakesLogger().warn(`LakesORM: ${table}.${name} left out: GENERATED ALWAYS AS IDENTITY takes no value, so the seed's rows get new ones (rows pointing at them won't match)`);
      } else if (!SeedExportCtl.SQL_NAME.test(name)) {
        leftOut.push(`${name} (not snake_case)`);
        lakesLogger().warn(`LakesORM: ${table}.${name} left out: its name isn't snake_case (letters, digits and _)`);
      } else {
        columns.push({ name, kind: SeedExportCtl.kindOf(column.type) });
      }
    }
    if (columns.length === 0) throw new LakesError(`table ${table} has no column seed -e can write`);

    // a key of one column that is written: it orders the rows, and finds them for the links
    const key = primary.length === 1 && columns.some((column) => column.name === primary[0]) ? primary[0] : undefined;
    const order = `${table}.${key ?? columns[0]!.name}`;
    const sql = `SELECT ${this.selectList(table, columns)} FROM ${this.connection.hydrator.sqlName(table, 'table')} ORDER BY ${order}`
      + (limit === undefined ? '' : ` LIMIT ${this.connection.hydrator.sqlCount(limit, 'limit')}`);
    const rows = this.integers(columns, await this.connection.rows<Record<string, unknown>>({ sql, params: [] }));
    return { table, columns, key, rows, leftOut };
  }

  // the columns of a SELECT: integers as text, so none loses digits (SQLite gives numbers past 2^53 rounded)
  private selectList(table: string, columns: ExportedColumn[]): string {
    return columns.map(({ name, kind }) => kind === 'integer' ? `CAST(${table}.${name} AS TEXT) AS ${name}` : `${table}.${name}`).join(', ');
  }

  // integers read as text back to numbers, or to bigints past Number.MAX_SAFE_INTEGER
  private integers(columns: ExportedColumn[], rows: Record<string, unknown>[]): Record<string, unknown>[] {
    const integerColumns = columns.filter((column) => column.kind === 'integer').map((column) => column.name);
    for (const row of rows) {
      for (const name of integerColumns) {
        const value = row[name];
        if (typeof value !== 'string' || !/^-?\d+$/.test(value)) continue;
        const number = Number(value);
        row[name] = Number.isSafeInteger(number) ? number : BigInt(value);
      }
    }
    return rows;
  }

  // with --limit: the rows the kept rows point at, so every foreign key of the seeds finds its row
  private async addReferencedRows(tables: string[], reads: Map<string, TableRead>, foreignKeys: Map<string, ForeignKey[]>): Promise<void> {
    // children first: the rows a child needs are added to its parent before the parent's own parents are looked at
    for (const table of [...tables].reverse()) {
      const child = reads.get(table)!;
      let added = true;
      // a foreign key to its own table: until no row is missing
      while (added) {
        added = false;
        for (const key of foreignKeys.get(table) ?? []) {
          const parent = reads.get(key.table);
          if (!parent || !child.columns.some((c) => c.name === key.column) || !parent.columns.some((c) => c.name === key.references)) continue;
          const present = new Set(parent.rows.map((row) => String(row[key.references])));
          const missing = [...new Map(child.rows
            .map((row) => row[key.column])
            .filter((value) => value !== null && value !== undefined && !present.has(String(value)))
            .map((value) => [String(value), value])).values()];
          if (missing.length === 0) continue;

          for (let start = 0; start < missing.length; start += SeedExportCtl.IN_SIZE) {
            const part = missing.slice(start, start + SeedExportCtl.IN_SIZE);
            const sql = `SELECT ${this.selectList(key.table, parent.columns)} FROM ${key.table} WHERE ${key.table}.${key.references} IN (${part.map((_, i) => `$${i + 1}`).join(', ')})`;
            const rows = this.integers(parent.columns, await this.connection.rows<Record<string, unknown>>({ sql, params: part }));
            parent.rows.push(...rows);
            if (rows.length > 0 && key.table === table) added = true;
          }
        }
      }
    }
  }

  // one plan per table: its rows, and the foreign keys set after the inserts (its own table, or a later seed's)
  private plans(tables: string[], reads: Map<string, TableRead>, foreignKeys: Map<string, ForeignKey[]>): SeedDataPlan[] {
    const position = new Map(tables.map((table, i) => [table, i]));
    const plans = tables.map((table): SeedDataPlan => {
      const read = reads.get(table)!;
      const syncKey = read.key && read.columns.find((c) => c.name === read.key)?.kind === 'integer' ? read.key : undefined;
      return { table, columns: read.columns, rows: read.rows, deferred: [], links: [], syncKey, leftOut: read.leftOut };
    });

    for (const plan of plans) {
      const read = reads.get(plan.table)!;
      for (const key of foreignKeys.get(plan.table) ?? []) {
        const target = position.get(key.table);
        // a parent inserted by an earlier seed: nothing to do
        if (target === undefined || !plan.columns.some((c) => c.name === key.column)) continue;
        if (key.table !== plan.table && target < position.get(plan.table)!) continue;

        if (!read.key) {
          lakesLogger().warn(`LakesORM: ${plan.table}.${key.column} points at ${key.table === plan.table ? 'its own table' : `${key.table}, whose seed runs later`}, `
            + `and ${plan.table} has no single-column primary key to set it after the insert: a row may come before the row it points at`);
          continue;
        }
        const pairs = plan.rows
          .filter((row) => row[key.column] !== null && row[key.column] !== undefined)
          .map((row): [unknown, unknown] => [row[read.key!], row[key.column]]);
        if (!plan.deferred.includes(key.column)) plan.deferred.push(key.column);
        if (pairs.length > 0) {
          // set by the seed that runs last of the two: its own, or the one of the table it points at
          plans[Math.max(target, position.get(plan.table)!)]!.links.push({ table: plan.table, key: read.key, column: key.column, pairs });
        }
      }
    }
    return plans;
  }
}
