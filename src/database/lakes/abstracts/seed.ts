// seed.ts: the base of every seed file
import type { SeedContext, SeedTarget } from '../interfaces/seed';
import { LakesError } from '../tools/lakes-error';

/**
 * What every seed file extends: run() writes rows, with the project's models (encrypted columns, ids and
 * timestamps handled as in the app), `DB.table()`, or `ctx.query(sql, params)`. The seed runner
 * (`bun run lakes seed -r`) runs each seed once, oldest first, in a transaction of its own, and records it;
 * a seed that fails is rolled back and not recorded. Where NODE_ENV=production, only the seeds whose
 * `production` is true run (data every environment needs: roles, countries...); the others are skipped.
 *
 *   export class Seed extends AbstractSeed {
 *     protected name = 'roles';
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
  /** true: it runs where NODE_ENV=production too; false (sample data, the default): skipped there. */
  public production = false;

  /** The most placeholders one INSERT gets from insertInChunks(), under SQLite's 32766 and PostgreSQL's 65535. */
  static readonly MAX_PARAMS = 30000;

  /**
   * Inserts many rows in several INSERTs of `size` rows (500 by default, fewer when a row has so many columns
   * that one INSERT would pass the databases' limit of placeholders). `target` is a model or `DB.table()`.
   * Every chunk is in the seed's transaction: a failure rolls back them all. Returns how many rows went in.
   *
   *   await this.insertInChunks(new UserTable(), users);
   */
  protected async insertInChunks<R extends object>(target: SeedTarget<R>, rows: R[], size = 500): Promise<number> {
    if (!Number.isInteger(size) || size < 1) {
      throw new LakesError(`insertInChunks() takes a size that is a whole number of 1 or more (it is ${size})`);
    }

    const columns = Math.max(1, ...rows.map((row) => Object.keys(row).length));
    const chunk = Math.max(1, Math.min(size, Math.floor(AbstractSeed.MAX_PARAMS / columns)));

    let inserted = 0;
    for (let start = 0; start < rows.length; start += chunk) {
      const part = rows.slice(start, start + chunk);
      await target.insert(part);
      inserted += part.length;
    }
    return inserted;
  }

  /** Writes the seed's rows. */
  public abstract run(ctx: SeedContext): Promise<void>;
}
