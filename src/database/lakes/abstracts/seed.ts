// seed.ts: the base of every seed file
import type { SeedContext, SeedTarget } from '../interfaces/seed';
import { chunkRows } from '../builder/query-mutations';
import { LakesPool } from '../pools/lakes-pool';

/**
 * What every seed file extends: run() writes rows, with the project's models (encrypted columns, ids and
 * timestamps handled as in the app), `DB.table()`, or `ctx.query(sql, params)`. The seed runner
 * (`bun run lakes seed -r`) runs each seed once, oldest first, in a transaction of its own, and records it;
 * a seed that fails is rolled back and not recorded. Where LAKES_ENV=production, only the seeds whose
 * `production` is true run (data every environment needs: roles, countries...); the others are skipped.
 *
 *   export class Seed extends AbstractSeed {
 *     protected override name = 'roles';
 *     public async run(): Promise<void> {
 *       await new RoleTable().insert([{ name: 'admin' }, { name: 'member' }]);
 *     }
 *   }
 */
export abstract class AbstractSeed {
  /** The key the seed is recorded under; the file name (without extension) when left out. */
  protected name?: string;
  /** The order the seeds run in; the file name's leading digits when left out. */
  protected timestamp?: number;
  /** true: it runs where LAKES_ENV=production too; false (sample data, the default): skipped there. */
  public production = false;

  /**
   * Inserts many rows in several INSERTs of `size` rows (500 by default, fewer when a row has so many columns
   * that one INSERT would pass the databases' limit of placeholders). `target` is a model or `DB.table()`.
   * Every chunk is in the seed's transaction: a failure rolls back them all. Returns how many rows went in.
   *
   *   await this.insertInChunks(new UserTable(), users);
   */
  protected async insertInChunks<R extends object>(target: SeedTarget<R>, rows: R[], size = 500): Promise<number> {
    // the chunks of the insert query builder's insertInChunks(), each through the target's insert()
    let inserted = 0;
    for (const part of chunkRows(rows, size)) {
      await target.insert(part);
      inserted += part.length;
    }
    return inserted;
  }

  /**
   * After rows went in with their ids: moves the table's id sequence past the largest id, so the next row the
   * app inserts gets a new one (PostgreSQL; nothing to do on SQLite). In the seed's transaction.
   *
   *   await this.syncIds('users');
   */
  protected async syncIds(table: string, column = 'id'): Promise<void> {
    const connection = new LakesPool();
    const sqlTable = connection.hydrator.sqlName(table, 'table');
    const sqlColumn = connection.hydrator.sqlName(column);
    const sql = connection.dialect.syncIds(sqlTable, sqlColumn);
    if (sql) await connection.sendQuery(sql, [sqlTable, sqlColumn]);
  }

  /** Writes the seed's rows. */
  public abstract run(ctx: SeedContext): Promise<void>;
}
