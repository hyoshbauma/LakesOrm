import type { LakesPool } from '../pools/lakes-pool';
import type { LakesResult } from '../interfaces/driver';
import { LakesError } from '../tools/lakes-error';

/**
 * The lock row of `<table>_lock` (made by `MigrationCtl.initialize()`): one run at a time, migrations and seeds
 * alike. A lock left by a crashed run expires after 10 minutes.
 */
export class MigrationLock {
  // the id of the lock this run holds
  private lockId?: string;

  /** @param connection where the lock queries run; @param table the migrations table (the lock is `<table>_lock`) */
  constructor(private readonly connection: LakesPool, private readonly table: string) {}

  /** Takes the lock when it is free or expired; false when another run holds it. */
  async acquire(): Promise<boolean> {
    const lockId = `${process.pid}-${Date.now()}`;
    const dialect = this.connection.dialect;

    const result = await this.connection.sendQuery(`
      UPDATE ${this.table}_lock
      SET locked_at = ${dialect.now()}, locked_by = $1
      WHERE id = 1 AND (locked_at IS NULL OR ${dialect.olderThan('locked_at', 10)})
      RETURNING *
    `, [lockId]) as LakesResult;

    const acquired = (result.rowCount ?? 0) > 0;
    if (acquired) this.lockId = lockId;

    return acquired;
  }

  /**
   * Keeps the lock held (called between migrations and between seeds): its time is set to now, so a long run
   * doesn't let it expire. A LakesError when another run took it over after it expired.
   */
  async refresh(): Promise<void> {
    const result = await this.connection.sendQuery(`
      UPDATE ${this.table}_lock
      SET locked_at = ${this.connection.dialect.now()}
      WHERE id = 1 AND locked_by = $1
    `, [this.lockId]) as LakesResult;

    if ((result.rowCount ?? 0) === 0) {
      throw new LakesError(`the lock of ${this.table}_lock was taken over by another run (a step took more than 10 minutes): stopped; check bun lakes migrate -s and seed -s`);
    }
  }

  /** Releases the lock, unless another run took it over after it expired. */
  async release(): Promise<void> {
    await this.connection.sendQuery(`
      UPDATE ${this.table}_lock
      SET locked_at = NULL, locked_by = NULL
      WHERE id = 1 AND locked_by = $1
    `, [this.lockId]);

    this.lockId = undefined;
  }
}
