import * as crypto from 'crypto';
import * as path from 'path';
import { readdir } from "node:fs/promises";
import type { Migration, MigrationContext, MigrationRecord, MigrationResult } from '../interfaces/migration';
import { LakesPool, transactions } from '../pools/lakes-pool';
import type { TransactionContext } from '../interfaces/transaction';
import { Injectable } from '../../../../container';
import { lakesTableMigrationPath } from '../tools/files-location';
import { lakesLogger } from '../tools/lakes-logger';
import { ConfigurationError, LakesError, toLakesOrmError } from "../tools/lakes-error";
import type { LakesResult, LakesTransactionClient } from '../interfaces/driver';

/**
 * The migration runner (`lakes migrate`): loads the project's migration files, runs the pending ones
 * (or rolls back the last ones) each in its own transaction, and records them in schema_migrations.
 * A lock row keeps two runs from migrating at once.
 */
@Injectable()
export class MigrationCtl {
  // the project's migration folder (relative to the working directory): where `lakes table -c` writes them
  private migrationsPath = `${lakesTableMigrationPath}/migration`;
  // the table that records the migrations run (and, with _lock, the lock row)
  private tableName: string;
  // where the migrations' queries run: not a constructor parameter, so the container does not inject one
  private readonly connection = new LakesPool();

  /** The runner records its migrations in schema_migrations. */
  constructor() {
    this.tableName = 'schema_migrations';
  }

  // Initialize migration tracking table
  async initialize(): Promise<void> {
    const dialect = this.connection.dialect;

    // the record of the migrations run: one row each, with the checksum of its source
    await this.connection.sendQuery(`
      CREATE TABLE IF NOT EXISTS ${this.tableName} (
        id ${dialect.autoIncrementKey()},
        name VARCHAR(255) NOT NULL UNIQUE,
        timestamp BIGINT NOT NULL,
        executed_at ${dialect.columnType('TIMESTAMP WITH TIME ZONE')} DEFAULT ${dialect.columnDefault('NOW()')},
        checksum VARCHAR(64) NOT NULL
      )
    `);


    // Create lock table for preventing concurrent migrations
    await this.connection.sendQuery(`
      CREATE TABLE IF NOT EXISTS ${this.tableName}_lock (
        id INTEGER PRIMARY KEY DEFAULT 1,
        locked_at ${dialect.columnType('TIMESTAMP WITH TIME ZONE')},
        locked_by VARCHAR(255),
        CONSTRAINT single_row CHECK (id = 1)
      )
    `);


    // the single lock row, made once
    await this.connection.sendQuery(`
      INSERT INTO ${this.tableName}_lock (id) VALUES (1)
      ON CONFLICT DO NOTHING
    `);
  }

  // the migrations of the project's migration folder, oldest first
  async loadMigrations() : Promise<Migration[]> {

    const migrationsAll: Migration[] = await this.loadMigrationsPath(this.migrationsPath);

    // two migrations with the same name would be tracked as one
    const names = new Set<string>();

    for (const migration of migrationsAll) {
      if (names.has(migration.name)) {
        throw new LakesError(`Duplicate migration name: ${migration.name}`);
      }
      names.add(migration.name);
    }

    return migrationsAll.sort((a, b) => a.timestamp - b.timestamp);
  }

  // Load all migration files
  private async loadMigrationsPath(migrationsPath: string): Promise<Migration[]> {

    migrationsPath = path.resolve(process.cwd(), migrationsPath);

    // no migration folder yet means no migrations
    const files = await readdir(migrationsPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [] as string[];
      throw error;
    });
    const migrationFiles = files
      .filter((f) => f.endsWith('.ts') || f.endsWith('.js'))
      .sort();

    const migrations: Migration[] = [];


    for (const file of migrationFiles) { 
      // an absolute path: import() finds it from any working directory
      const filePath = path.join(migrationsPath, file);
      // import the file: a syntax error or a missing import is reported with the file's name
      let module: { Migration?: new () => Migration };
      try {
        module = await import(filePath);
      } catch (error) {
        throw new LakesError(`migration ${file} could not be loaded: ${(error as Error).message}`, { cause: error });
      }

      if (typeof module.Migration !== 'function') {
        throw new LakesError(`migration ${file} must export a class named Migration (export class Migration implements AbstractMigration)`);
      }

      // get the class and create an instance of the class
      const moduleClass = new module.Migration();

      if (typeof moduleClass.up !== 'function' || typeof moduleClass.down !== 'function') {
        throw new LakesError(`Migration ${file} must define up() and down()`);
      }

      // bound to the instance so that up() and down() can use this; toString() keeps
      // returning the source, which the checksum is computed from
      const bind = (method: Migration['up']): Migration['up'] =>
        Object.assign(method.bind(moduleClass), { toString: () => method.toString() });

      migrations.push({
        name: moduleClass.name || path.basename(file, path.extname(file)),
        timestamp: moduleClass.timestamp || this.extractTimestamp(file),
        up: bind(moduleClass.up),
        down: bind(moduleClass.down),
      });
    }

    return migrations.sort((a, b) => a.timestamp - b.timestamp);
  }

  // the leading digits of a file name, for a migration with no timestamp of its own; 0 when there are none
  private extractTimestamp(filename: string): number {
    const match = filename.match(/^(\d+)/);
    return match ? parseInt(match[1]?? "1 ", 10) : 0;
  }

  // Get executed migrations from database
  async getExecutedMigrations(): Promise<MigrationRecord[]> {
    // in the order they ran (id), so that down() undoes the last one run first
    const result = await this.connection.sendQuery(`SELECT * FROM ${this.tableName} ORDER BY id ASC`) as LakesResult;
    return result.rows;
  }

  // Calculate checksum for migration content
  private async calculateChecksum(migration: Migration): Promise<string> {
    const content = migration.up.toString() + migration.down.toString();
    return crypto.createHash('sha256').update(content).digest('hex');
  }

  // the id of the lock this run holds
  private lockId?: string;

  // Acquire migration lock
  private async acquireLock(): Promise<boolean> {
    const lockId = `${process.pid}-${Date.now()}`;
    const dialect = this.connection.dialect;

    const result = await this.connection.sendQuery(`
      UPDATE ${this.tableName}_lock
      SET locked_at = ${dialect.now()}, locked_by = $1
      WHERE id = 1 AND (locked_at IS NULL OR ${dialect.olderThan('locked_at', 10)})
      RETURNING *
    `, [lockId]) as LakesResult;

    const acquired = (result.rowCount ?? 0) > 0;
    if (acquired) this.lockId = lockId;

    return acquired;
  }

  // Release migration lock, unless another run took over the lock after it expired
  private async releaseLock(): Promise<void> {
    await this.connection.sendQuery(`
      UPDATE ${this.tableName}_lock
      SET locked_at = NULL, locked_by = NULL
      WHERE id = 1 AND locked_by = $1
    `, [this.lockId]);

    this.lockId = undefined;
  }

  // Run pending migrations
  async up(options: { steps?: number } = {}): Promise<MigrationResult[]> {
    const client = await this.connection.connectClient();
    // set when a ROLLBACK failed: the client may still be inside the transaction
    let broken = false;
    const results: MigrationResult[] = [];
    let locked = false;
    // the schema builders a migration calls (createTable().execute(), DB.rawQuery()...) run on this
    // client, inside the migration's BEGIN ... COMMIT, so a failed migration is rolled back whole
    const transaction: TransactionContext = { client, open: true, savepoints: 0 };

    try {
      // Acquire lock
      locked = await this.acquireLock();
      if (!locked) {
        throw new LakesError(`could not acquire the migration lock: another migration may be running. A lock left by a crashed run expires after 10 minutes (table ${this.tableName}_lock)`);
      }

      // the files not recorded yet, oldest first; `steps` keeps only that many
      const migrations = await this.loadMigrations();
      const executed = await this.getExecutedMigrations();
      const executedNames = new Set(executed.map((m) => m.name));

      const pending = migrations.filter((m) => !executedNames.has(m.name));
      const toRun = options.steps ? pending.slice(0, options.steps) : pending;

      for (const migration of toRun) {
        const startTime = Date.now();

        try {
          await client.query('BEGIN');

          // what up() is given: queries on the migration's client, and a log line prefixed with its name
          const ctx: MigrationContext = {
            query: (sql, params) => this.connection.sendQuery(sql, params, client) as Promise<LakesResult>,
            log: (msg) => lakesLogger().info(`  [${migration.name}] ${msg}`),
          };

          lakesLogger().info(`Running migration: ${migration.name}`);
          await transactions.run(transaction, () => migration.up(ctx));

          // Record migration
          const checksum = await this.calculateChecksum(migration);
          await client.query(
            `INSERT INTO ${this.tableName} (name, timestamp, checksum) VALUES ($1, $2, $3)`,
            [migration.name, migration.timestamp, checksum]
          );

          await client.query('COMMIT');

          results.push({
            name: migration.name,
            status: 'success',
            duration: Date.now() - startTime,
          });

          lakesLogger().info(`Completed: ${migration.name} (${Date.now() - startTime}ms)`);
        } catch (error) {
          if (!(await this.rollBack(client))) broken = true;

          results.push({
            name: migration.name,
            status: 'failed',
            duration: Date.now() - startTime,
            error: (error as Error).message,
          });

          // stop on the first failure
          throw this.failure('up', migration.name, error);
        }
      }

      return results;
    } finally {
      // a query a migration did not await must not use the client once it is back in the pool
      transaction.open = false;
      // only the run that holds the lock may release it; the client is given back even if unlocking fails
      try {
        if (locked) await this.releaseLock();
      } finally {
        // back to the pool, open, unless its ROLLBACK failed
        this.connection.release(client, broken);
      }
    }
  }

  // Rollback migrations
  async down(options: { steps?: number } = {}): Promise<MigrationResult[]> {
    const client = await this.connection.connectClient();
    // set when a ROLLBACK failed: the client may still be inside the transaction
    let broken = false;
    const results: MigrationResult[] = [];
    let locked = false;
    // as in up(): the rollback's statements run inside its BEGIN ... COMMIT
    const transaction: TransactionContext = { client, open: true, savepoints: 0 };

    try {
      locked = await this.acquireLock();
      if (!locked) {
        throw new LakesError(`could not acquire the migration lock: another migration may be running. A lock left by a crashed run expires after 10 minutes (table ${this.tableName}_lock)`);
      }

      const migrations = await this.loadMigrations();
      const executed = await this.getExecutedMigrations();

      // Get migrations to rollback (most recent first)
      const toRollback = executed
        .slice()
        .reverse()
        .slice(0, options.steps || 1);

      for (const record of toRollback) {
        const migration = migrations.find((m) => m.name === record.name);

        // skipping it would leave its row as the latest one: every later down() would stop on it again
        if (!migration) {
          throw new LakesError(
            `migration ${record.name} has run but its file is missing, so it can't be rolled back: restore the file `
            + `(from version control) and run the command again, or, if its changes are already undone, delete its row from ${this.tableName}`
          );
        }

        const startTime = Date.now();

        try {
          await client.query('BEGIN');

          const ctx: MigrationContext = {
            query: (sql, params) => this.connection.sendQuery(sql, params, client) as Promise<LakesResult>,
            log: (msg) => lakesLogger().info(`  [${migration.name}] ${msg}`),
          };

          lakesLogger().info(`Rolling back: ${migration.name}`);
          await transactions.run(transaction, () => migration.down(ctx));

          // Remove migration record
          await client.query(
            `DELETE FROM ${this.tableName} WHERE name = $1`,
            [migration.name]
          );

          await client.query('COMMIT');

          results.push({
            name: migration.name,
            status: 'success',
            duration: Date.now() - startTime,
          });

          lakesLogger().info(`Rolled back: ${migration.name} (${Date.now() - startTime}ms)`);
        } catch (error) {
          if (!(await this.rollBack(client))) broken = true;

          results.push({
            name: migration.name,
            status: 'failed',
            duration: Date.now() - startTime,
            error: (error as Error).message,
          });

          throw this.failure('down', migration.name, error);
        }
      }

      return results;
    } finally {
      // a query a migration did not await must not use the client once it is back in the pool
      transaction.open = false;
      // only the run that holds the lock may release it; the client is given back even if unlocking fails
      try {
        if (locked) await this.releaseLock();
      } finally {
        // back to the pool, open, unless its ROLLBACK failed
        this.connection.release(client, broken);
      }
    }
  }

  // ROLLBACK after a failed migration; a failure of the ROLLBACK itself is logged, not thrown,
  // so that the migration's own error is the one reported. Returns false when it failed: the
  // client may still be inside the transaction, so it is closed instead of going back to the pool
  private async rollBack(client: LakesTransactionClient): Promise<boolean> {
    try {
      await client.query('ROLLBACK');
      return true;
    } catch (rollbackError) {
      lakesLogger().error('LakesORM: ROLLBACK failed after a failed migration; the connection is closed', rollbackError);
      return false;
    }
  }

  // the error of a failed migration: its name and what went wrong, with the original error as the cause
  private failure(direction: 'up' | 'down', name: string, error: unknown): unknown {
    const lakesError = toLakesOrmError(error);
    const reason = lakesError instanceof Error ? lakesError.message.replace(/^LakesORM: /, '') : String(error);
    const action = direction === 'up' ? 'failed and was rolled back' : 'could not be rolled back; its changes were kept';

    return new LakesError(`migration ${name} ${action}: ${reason}`, { cause: lakesError });
  }

  /**
   * Records migrations as run without running them (`lakes database --import`: their tables are already
   * in the database). Returns the names recorded now; one recorded before is left as it is.
   */
  async markExecuted(names: string[]): Promise<string[]> {
    const migrations = (await this.loadMigrations()).filter((m) => names.includes(m.name));
    const missing = names.filter((name) => !migrations.some((m) => m.name === name));
    if (missing.length) {
      throw new LakesError(`migration ${missing.join(', ')} not found in the migration folder, so it can't be recorded as run`);
    }

    const recorded: string[] = [];
    for (const migration of migrations) {
      const checksum = await this.calculateChecksum(migration);
      const result = await this.connection.sendQuery(
        `INSERT INTO ${this.tableName} (name, timestamp, checksum) VALUES ($1, $2, $3) ON CONFLICT (name) DO NOTHING`,
        [migration.name, migration.timestamp, checksum]
      ) as LakesResult;
      if ((result.rowCount ?? 0) > 0) recorded.push(migration.name);
    }
    return recorded;
  }

  // Get migration status
  async status(): Promise<{ pending: string[]; executed: string[] }> {
    const migrations = await this.loadMigrations();
    const executed = await this.getExecutedMigrations();
    const executedNames = new Set(executed.map((m) => m.name));

    return {
      pending: migrations.filter((m) => !executedNames.has(m.name)).map((m) => m.name),
      executed: executed.map((m) => m.name),
    };
  }

  // Close database connection
  async close(): Promise<void> {
    let pool;
    try {
      pool = this.connection.sharedPool();
    } catch (error) {
      // no pool could be made (DATABASE_URL or DB_DRIVER is wrong): there is nothing to close,
      // and the command already reported why
      if (error instanceof ConfigurationError) return;
      throw error;
    }
    await pool.end();
  }
}