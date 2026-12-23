// transaction-runner.ts
import type { Pool, PoolClient } from "pg";
import { Database, type TransactionContext } from "./database";
import { LakesOrmError } from "../errors";

const savepointName = (n: number) => `lakes_savepoint_${n}`;

/**
 * Runs transactions: DB.transaction() (a callback inside BEGIN ... COMMIT, or a savepoint when nested)
 * and DB.beginTransaction() / DB.commit() / DB.rollBack() / DB.savePoint().
 */
export class TransactionRunner extends Database {

  async run<R>(work: () => Promise<R>): Promise<R> {
    const current = Database.transactions.getStore();
    if (current?.open) return this.savepoint(current, work);

    const client = await this.connect();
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

  /**
   * DB.beginTransaction(): BEGIN, and every query made after it by the code that called it runs in
   * the transaction until DB.commit() or DB.rollBack(). Inside an open transaction it opens a nested
   * level instead (a savepoint), that the next DB.commit() / DB.rollBack() ends.
   */
  begin(): Promise<void> {
    const current = Database.transactions.getStore();
    if (current?.open) return this.beginLevel(current);

    // entered before the first await, so the caller's code after `await DB.beginTransaction()` sees it
    const context: TransactionContext = { client: undefined as unknown as PoolClient, open: false, savepoints: 0, manual: true, levels: [], points: [] };
    Database.transactions.enterWith(context);
    return this.open(context);
  }

  /** DB.commit(): COMMIT the transaction, or RELEASE the savepoint of the innermost nested level. */
  async commit(): Promise<void> {
    const context = this.current("commit");
    const level = context.levels?.pop();

    if (level !== undefined) {
      this.forgetAfter(context, level - 1);
      await context.client.query(`RELEASE SAVEPOINT ${savepointName(level)}`);
      return;
    }
    this.ownedByBegin(context, "commit");

    // whether COMMIT succeeds or fails, the transaction is over
    context.open = false;
    try {
      await context.client.query('COMMIT');
    } catch (error) {
      context.client.release(error as Error);
      throw error;
    }
    context.client.release();
  }

  /**
   * DB.rollBack(): ROLLBACK the transaction, or undo only the innermost nested level.
   * DB.rollBack(point): undo everything since DB.savePoint() returned `point`; the transaction stays open.
   */
  async rollBack(point?: string): Promise<void> {
    const context = this.current("rollBack");

    if (point !== undefined) {
      const n = context.points?.find((saved) => savepointName(saved) === point);
      if (n === undefined) {
        throw new LakesOrmError(`LakesORM: DB.rollBack('${point}'): no such savepoint in the open transaction`);
      }
      // later savepoints are gone after ROLLBACK TO; the savepoint itself stays, to return to again
      this.forgetAfter(context, n);
      await context.client.query(`ROLLBACK TO SAVEPOINT ${point}`);
      return;
    }

    const level = context.levels?.pop();
    if (level !== undefined) {
      this.forgetAfter(context, level - 1);
      await context.client.query(`ROLLBACK TO SAVEPOINT ${savepointName(level)}`);
      await context.client.query(`RELEASE SAVEPOINT ${savepointName(level)}`);
      return;
    }
    this.ownedByBegin(context, "rollBack");

    context.open = false;
    try {
      await context.client.query('ROLLBACK');
    } catch (error) {
      // a client whose ROLLBACK failed may still be inside the transaction: given the error, pg-pool destroys it
      context.client.release(error as Error);
      throw error;
    }
    context.client.release();
  }

  /** DB.savePoint(): a savepoint in the open transaction; DB.rollBack(point) returns to it. */
  async savePoint(): Promise<string> {
    const context = this.current("savePoint");
    const n = ++context.savepoints;
    await context.client.query(`SAVEPOINT ${savepointName(n)}`);
    (context.points ??= []).push(n);
    return savepointName(n);
  }

  // the pool itself, even when called from code that ran in a transaction that has ended
  private connect(): Promise<PoolClient> {
    const pool: Pool = Database.transactions.exit(() => this.lakesOrm.db);
    return this.connectClient(pool);
  }

  private async open(context: TransactionContext): Promise<void> {
    const client = await this.connect();
    try {
      await client.query('BEGIN');
    } catch (error) {
      client.release(error as Error);
      throw error;
    }
    context.client = client;
    context.open = true;
  }

  private async beginLevel(context: TransactionContext): Promise<void> {
    const n = ++context.savepoints;
    await context.client.query(`SAVEPOINT ${savepointName(n)}`);
    (context.levels ??= []).push(n);
  }

  private current(method: string): TransactionContext {
    const context = Database.transactions.getStore();
    if (!context?.open) {
      throw new LakesOrmError(`LakesORM: DB.${method}() without an open transaction; call DB.beginTransaction() first`);
    }
    return context;
  }

  private ownedByBegin(context: TransactionContext, method: string): void {
    if (!context.manual) {
      throw new LakesOrmError(`LakesORM: DB.${method}() cannot end a DB.transaction(): it commits when its callback returns and rolls back when it throws`);
    }
  }

  // savepoints made after savepoint `n` no longer exist
  private forgetAfter(context: TransactionContext, n: number): void {
    context.levels = context.levels?.filter((level) => level <= n);
    context.points = context.points?.filter((point) => point <= n);
  }

  // a DB.transaction() inside another: its own savepoint, so its failure only undoes its own work
  private async savepoint<R>(context: TransactionContext, work: () => Promise<R>): Promise<R> {
    const n = ++context.savepoints;
    const name = savepointName(n);
    await context.client.query(`SAVEPOINT ${name}`);

    try {
      const result = await work();
      await context.client.query(`RELEASE SAVEPOINT ${name}`);
      return result;
    } catch (error) {
      try {
        await context.client.query(`ROLLBACK TO SAVEPOINT ${name}`);
      } catch (rollbackError) {
        // the callback's error is the one to report; the outer transaction can't commit after this anyway
        console.error(`LakesORM: ROLLBACK TO SAVEPOINT ${name} failed`, rollbackError);
      }
      throw error;
    } finally {
      // DB.savePoint() points and levels opened inside the callback ended with its savepoint
      this.forgetAfter(context, n - 1);
    }
  }
}
