// seed.ts: the base of every seed file
import type { SeedContext } from '../interfaces/seed';

/**
 * What every seed file extends: run() writes rows, with the project's models (encrypted columns, ids and
 * timestamps handled as in the app), `DB.table()`, or `ctx.query(sql, params)`. The seed runner
 * (`bun run lakes seed -r`) runs each seed once, oldest first, in a transaction of its own, and records it;
 * a seed that fails is rolled back and not recorded.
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

  /** Writes the seed's rows. */
  public abstract run(ctx: SeedContext): Promise<void>;
}
