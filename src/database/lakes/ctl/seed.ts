import * as crypto from 'crypto';
import * as path from 'path';
import { Injectable } from '../../../../container';
import type { LakesResult, LakesTransactionClient } from '../interfaces/driver';
import type { Seed, SeedContext, SeedRecord, SeedResult, SeedRunOptions, SeedStatus } from '../interfaces/seed';
import type { TransactionContext } from '../interfaces/transaction';
import { LakesPool, transactions } from '../pools/lakes-pool';
import { lakesSeedPath } from '../tools/files-location';
import { LakesError, toLakesOrmError } from '../tools/lakes-error';
import { lakesLogger } from '../tools/lakes-logger';
import { bindMethod, fileTimestamp, loadModules } from '../tools/module-loader';
import { MigrationCtl } from './migration';
import { MigrationLock } from './migration-lock';

/**
 * The seed runner (`lakes seed -r`): loads the project's seed files, runs those not run yet (or, with `again`,
 * every one) oldest first, each in its own transaction, and records them in schema_seeds. It takes the
 * migrations' lock row, so a seed run and a migration run never overlap.
 */
@Injectable()
export class SeedCtl {
  /** The table that records the seeds run. */
  static readonly TABLE = 'schema_seeds';

  // the project's seed folder (relative to the working directory)
  private seedsPath = lakesSeedPath;
  // where the seeds' queries run: not a constructor parameter, so the container does not inject one
  private readonly connection = new LakesPool();
  // the migrations' lock row
  private readonly lock = new MigrationLock(this.connection, MigrationCtl.TABLE);

  /** @param migrations the migration runner: its tables hold the lock row the seeds take too */
  constructor(private readonly migrations: MigrationCtl = new MigrationCtl()) {}

  /** Makes schema_seeds, and the migrations' tables when they aren't there yet (for the lock row). */
  async initialize(): Promise<void> {
    await this.migrations.initialize();

    const dialect = this.connection.dialect;

    await this.connection.sendQuery(`
      CREATE TABLE IF NOT EXISTS ${SeedCtl.TABLE} (
        id ${dialect.autoIncrementKey()},
        name VARCHAR(255) NOT NULL UNIQUE,
        timestamp BIGINT NOT NULL,
        executed_at ${dialect.columnType('TIMESTAMP WITH TIME ZONE')} DEFAULT ${dialect.columnDefault('NOW()')},
        checksum VARCHAR(64) NOT NULL
      )
    `);
  }

  /** The seeds of the project's seed folder, oldest first. Two seeds with one name are a `LakesError`. */
  async loadSeeds(): Promise<Seed[]> {
    const modules = await loadModules<{ name?: string; timestamp?: number; production?: unknown; run?: Seed['run'] }>(
      this.seedsPath, 'Seed', 'seed', 'export class Seed extends AbstractSeed',
    );

    const seeds: Seed[] = modules.map(({ file, instance }) => {
      if (typeof instance.run !== 'function') {
        throw new LakesError(`seed ${file} must define run()`);
      }

      return {
        name: instance.name || path.basename(file, path.extname(file)),
        timestamp: instance.timestamp || fileTimestamp(file),
        file,
        run: bindMethod(instance, instance.run),
        production: instance.production === true,
      };
    });

    const names = new Set<string>();
    for (const seed of seeds) {
      if (names.has(seed.name)) throw new LakesError(`two seeds are named ${seed.name}: give one of them another name`);
      names.add(seed.name);
    }

    // stable: seeds with the same timestamp keep their file-name order
    return seeds.sort((a, b) => a.timestamp - b.timestamp);
  }

  /** The seeds recorded as run, in the order they first ran. */
  async getExecutedSeeds(): Promise<SeedRecord[]> {
    const result = await this.connection.sendQuery(`SELECT * FROM ${SeedCtl.TABLE} ORDER BY id ASC`) as LakesResult;
    return result.rows as SeedRecord[];
  }

  /** The hash of a seed's run(): a changed file gets a new one. */
  private checksum(seed: Seed): string {
    return crypto.createHash('sha256').update(seed.run.toString()).digest('hex');
  }

  /**
   * Runs the seeds not run yet, oldest first, and records them; `only` keeps one seed, `again` runs seeds that
   * already ran too. Each seed runs in a transaction: the models and `DB.table()` it calls join it, and a seed
   * that fails is rolled back, not recorded, and stops the run (the seeds before it stay).
   */
  async run(options: SeedRunOptions = {}): Promise<SeedResult[]> {
    await this.initialize();

    const client = await this.connection.connectClient();
    // set when a ROLLBACK failed: the client may still be inside the transaction
    let broken = false;
    let locked = false;
    const results: SeedResult[] = [];
    // the queries a seed runs (models, DB.table(), DB.rawQuery()) go to this client, inside its BEGIN ... COMMIT
    const transaction: TransactionContext = { client, open: true, savepoints: 0 };

    try {
      locked = await this.lock.acquire();
      if (!locked) {
        throw new LakesError(`could not acquire the migration lock: a migration or seed run may be going on. A lock left by a crashed run expires after 10 minutes (table ${MigrationCtl.TABLE}_lock)`);
      }

      // a seed written for tables a pending migration makes would fail halfway
      const pending = (await this.migrations.status()).pending;
      if (pending.length) {
        throw new LakesError(`${pending.length} migration(s) not run yet (${pending.join(', ')}): run bun lakes migrate -u first, then the seeds`);
      }

      const seeds = this.select(await this.loadSeeds(), options.only);
      const production = SeedCtl.inProduction();
      const executed = new Map((await this.getExecutedSeeds()).map((record) => [record.name, record]));

      for (const seed of seeds) {
        const record = executed.get(seed.name);
        const checksum = this.checksum(seed);

        // sample data never goes into a production database
        if (production && !seed.production) {
          results.push({ name: seed.name, status: 'skipped', reason: 'not for production', duration: 0 });
          continue;
        }

        if (record && !options.again) {
          if (record.checksum !== checksum) {
            lakesLogger().warn(`seed ${seed.name} changed since it ran; it is not run again (run it again with --again)`);
          }
          results.push({ name: seed.name, status: 'skipped', reason: 'already run', duration: 0 });
          continue;
        }

        const startTime = Date.now();

        try {
          await client.query('BEGIN');

          const ctx: SeedContext = {
            query: (sql, params) => this.connection.sendQuery(sql, params, client) as Promise<LakesResult>,
            log: (message) => lakesLogger().info(`  [${seed.name}] ${message}`),
          };

          lakesLogger().info(`Seeding: ${seed.name}`);
          await transactions.run(transaction, () => seed.run(ctx));

          // recorded once; run again, its row gets the new checksum and time
          await client.query(record
            ? `UPDATE ${SeedCtl.TABLE} SET timestamp = $2, checksum = $3, executed_at = ${this.connection.dialect.now()} WHERE name = $1`
            : `INSERT INTO ${SeedCtl.TABLE} (name, timestamp, checksum) VALUES ($1, $2, $3)`,
            [seed.name, seed.timestamp, checksum]);

          await client.query('COMMIT');

          results.push({ name: seed.name, status: 'success', duration: Date.now() - startTime });
          lakesLogger().info(`Seeded: ${seed.name} (${Date.now() - startTime}ms)`);
        } catch (error) {
          if (!(await this.rollBack(client))) broken = true;

          results.push({ name: seed.name, status: 'failed', duration: Date.now() - startTime, error: (error as Error).message });

          // stop on the first failure
          throw this.failure(seed.name, error);
        }
      }

      return results;
    } finally {
      // a query a seed did not await must not use the client once it is back in the pool
      transaction.open = false;
      try {
        if (locked) await this.lock.release();
      } finally {
        this.connection.release(client, broken);
      }
    }
  }

  /** Whether NODE_ENV is production (any case): then only the seeds marked `production = true` run. */
  static inProduction(): boolean {
    // read by a name in a variable: bun build replaces process.env.NODE_ENV with its own value when it bundles
    const name = 'NODE_ENV';
    return process.env[name]?.trim().toLowerCase() === 'production';
  }

  /** Where each seed stands: not run, run, changed since it ran, or run but its file gone. */
  async status(): Promise<SeedStatus> {
    await this.initialize();

    const seeds = await this.loadSeeds();
    const executed = new Map((await this.getExecutedSeeds()).map((record) => [record.name, record]));

    return {
      pending: seeds.filter((seed) => !executed.has(seed.name)).map((seed) => seed.name),
      executed: seeds.filter((seed) => executed.has(seed.name)).map((seed) => seed.name),
      changed: seeds.filter((seed) => {
        const record = executed.get(seed.name);
        return record !== undefined && record.checksum !== this.checksum(seed);
      }).map((seed) => seed.name),
      missing: [...executed.keys()].filter((name) => !seeds.some((seed) => seed.name === name)),
    };
  }

  // the seeds a run takes: all of them, or the one named (by its name or its file, with or without extension)
  private select(seeds: Seed[], only: string | undefined): Seed[] {
    if (only === undefined) return seeds;

    const wanted = only.trim();
    const found = seeds.filter((seed) =>
      seed.name === wanted || seed.file === wanted || path.basename(seed.file, path.extname(seed.file)) === wanted);

    if (found.length === 0) {
      const known = seeds.map((seed) => seed.name).join(', ') || 'none';
      throw new LakesError(`no seed named ${wanted} in ${this.seedsPath} (seeds: ${known})`);
    }
    return found;
  }

  // ROLLBACK after a failed seed; its own failure is logged, not thrown, so the seed's error is the one reported.
  // false when it failed: the client may still be inside the transaction and is closed instead of reused
  private async rollBack(client: LakesTransactionClient): Promise<boolean> {
    try {
      await client.query('ROLLBACK');
      return true;
    } catch (rollbackError) {
      lakesLogger().error('LakesORM: ROLLBACK failed after a failed seed; the connection is closed', rollbackError);
      return false;
    }
  }

  // the error of a failed seed: its name and what went wrong (never the values), with the original error as the cause
  private failure(name: string, error: unknown): unknown {
    const lakesError = toLakesOrmError(error);
    const reason = lakesError instanceof Error ? lakesError.message.replace(/^LakesORM: /, '') : String(error);

    return new LakesError(`seed ${name} failed and was rolled back: ${reason}`, { cause: lakesError });
  }
}
