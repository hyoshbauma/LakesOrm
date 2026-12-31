// seed-export.ts: `lakes seed -e`, seeds of the rows tables hold now
import { Injectable } from '../../../../container';
import type { SeedExport, SeedExportOptions } from '../interfaces/seed';
import { naming } from '../hydrator/lakes-naming';
import { LakesPool } from '../pools/lakes-pool';
import { SeedTemplate } from '../templates/seed.template';
import { LakesError } from '../tools/lakes-error';
import { lakesLogger } from '../tools/lakes-logger';
import { MigrationCtl } from './migration';
import { SeedCtl } from './seed';

/**
 * `lakes seed -e [tables]`: one seed per table, `<table>-data`, holding the rows the table has now, as they are
 * stored: an encrypted column stays encrypted (no plain text in the file; running the seed needs the same
 * APP_KEY), a hashed password stays the hash. The seeds insert with `DB.table()` (no model: nothing is
 * encrypted twice, timestamps are kept) and run a table after those its foreign keys point at.
 */
@Injectable()
export class SeedExportCtl {
  /** LakesORM's own tables, never exported. */
  static readonly OWN_TABLES = [MigrationCtl.TABLE, `${MigrationCtl.TABLE}_lock`, SeedCtl.TABLE];

  // what a table name must look like to be exported: DB.table() writes it as it is
  private static readonly SQL_NAME = /^[a-z_][a-z0-9_]*$/;

  // the database the rows are read from
  private readonly connection = new LakesPool();

  /** @param seedTemplate writes the seed files */
  constructor(private readonly seedTemplate: SeedTemplate = new SeedTemplate()) {}

  /** Writes the seeds; what each table gave, in the order the seeds run. */
  async run(options: SeedExportOptions = {}): Promise<SeedExport[]> {
    const limit = options.limit;
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      throw new LakesError(`seed -e --limit takes a whole number of 1 or more (it is ${limit})`);
    }

    const references = await this.tableReferences();
    const tables = this.ordered(this.selected(references, options.tables), references);

    // read every table first: a file is written only when the whole export worked
    const exports: { table: string; rows: Record<string, unknown>[] }[] = [];
    for (const table of tables) {
      const sql = `SELECT * FROM ${this.connection.hydrator.sqlName(table, 'table')} ORDER BY 1${limit === undefined ? '' : ` LIMIT ${this.connection.hydrator.sqlCount(limit, 'limit')}`}`;
      exports.push({ table, rows: await this.connection.rows<Record<string, unknown>>({ sql, params: [] }) });
    }

    const files = await this.seedTemplate.createDataFiles(exports.filter((e) => e.rows.length > 0));
    return exports.map((e) => {
      const file = files.get(e.table);
      return file ? { table: e.table, seed: file.seed, file: file.file, rows: e.rows.length } : { table: e.table, rows: 0 };
    });
  }

  // table -> the tables its foreign keys point at (itself left out), for every table but LakesORM's own
  private async tableReferences(): Promise<Map<string, Set<string>>> {
    const rows = await this.connection.rows<{ table_name: string; references_table: string | null }>({
      sql: this.connection.dialect.tableReferences(), params: [],
    });
    const references = new Map<string, Set<string>>();
    for (const row of rows) {
      if (SeedExportCtl.OWN_TABLES.includes(row.table_name)) continue;
      const set = references.get(row.table_name) ?? new Set<string>();
      if (row.references_table && row.references_table !== row.table_name) set.add(row.references_table);
      references.set(row.table_name, set);
    }
    return references;
  }

  // the tables asked for (a SQL name, or a key: orderItem -> order_items), or every table
  private selected(references: Map<string, Set<string>>, wanted?: string[]): string[] {
    if (!wanted || wanted.length === 0) {
      if (references.size === 0) throw new LakesError('the database has no table to export (run bun lakes migrate -u first)');
      // a name that isn't snake_case can't be written by DB.table(): left out, with a warning
      return [...references.keys()].filter((table) => {
        if (SeedExportCtl.SQL_NAME.test(table)) return true;
        lakesLogger().warn(`LakesORM: table ${table} left out: its name isn't snake_case (letters, digits and _)`);
        return false;
      });
    }
    const names = wanted.map((name) => {
      const trimmed = name.trim();
      if (references.has(trimmed) && SeedExportCtl.SQL_NAME.test(trimmed)) return trimmed;
      const fromKey = /^[A-Za-z][A-Za-z0-9_]*$/.test(trimmed) ? naming.toTableName(trimmed) : undefined;
      if (fromKey && references.has(fromKey)) return fromKey;
      const known = [...references.keys()].join(', ') || 'none';
      throw new LakesError(`no table named ${trimmed} in the database (tables: ${known})`);
    });
    return [...new Set(names)];
  }

  // parents first: a table comes after the tables it references that are exported too (a cycle: by name)
  private ordered(tables: string[], references: Map<string, Set<string>>): string[] {
    const left = [...tables].sort();
    const ordered: string[] = [];
    while (left.length > 0) {
      const ready = left.find((table) => [...(references.get(table) ?? [])].every((parent) => !left.includes(parent))) ?? left[0]!;
      ordered.push(ready);
      left.splice(left.indexOf(ready), 1);
    }
    return ordered;
  }
}
