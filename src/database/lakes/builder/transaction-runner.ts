// transaction-runner.ts
import type { Pool } from "pg";
import { Database, type TransactionContext } from "./database";

/** Runs a DB.transaction() callback inside BEGIN ... COMMIT, or a savepoint when nested. */
export class TransactionRunner extends Database {

  async run<R>(work: () => Promise<R>): Promise<R> {
    const current = Database.transactions.getStore();
    if (current?.open) return this.savepoint(current, work);

    // the pool itself, even when called from code that ran in a transaction that has ended
    const pool: Pool = Database.transactions.exit(() => this.lakesOrm.db);
    const client = await pool.connect();
    const context: TransactionContext = { client, open: true, savepoints: 0 };
    let failedRollback: Error | undefined;

    try {
      await client.query('BEGIN');
      const result = await Database.transactions.run(context, work);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        failedRollback = rollbackError as Error;
      }
      throw error;
    } finally {
      // a query still running from the callback must not use the client once it is back in the pool
      context.open = false;
      // a client whose ROLLBACK failed may still be inside the transaction: given the error, pg-pool destroys it
      client.release(failedRollback);
    }
  }

  // a DB.transaction() inside another: its own savepoint, so its failure only undoes its own work
  private async savepoint<R>(context: TransactionContext, work: () => Promise<R>): Promise<R> {
    const name = `lakes_savepoint_${++context.savepoints}`;
    await context.client.query(`SAVEPOINT ${name}`);

    try {
      const result = await work();
      await context.client.query(`RELEASE SAVEPOINT ${name}`);
      return result;
    } catch (error) {
      await context.client.query(`ROLLBACK TO SAVEPOINT ${name}`);
      throw error;
    }
  }
}
