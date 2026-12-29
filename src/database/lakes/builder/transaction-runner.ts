// transaction-runner.ts
import type { LakesTransactionClient } from "../interfaces/driver";
import { LakesPool, transactions } from "../pools/lakes-pool";
import type { TransactionContext } from "../interfaces/transaction";
import { lakesLogger } from "../tools/lakes-logger";
import { LakesError } from "../tools/lakes-error";

// the SQL name of savepoint n, numbered per transaction: lakes_savepoint_1, lakes_savepoint_2...
const savepointName = (n: number) => `lakes_savepoint_${n}`;

/**
 * Runs transactions: DB.transaction() (a callback inside BEGIN ... COMMIT, or a savepoint when nested)
 * and DB.beginTransaction() / DB.commit() / DB.rollBack() / DB.savePoint().
 */
export class TransactionRunner {

  // a plain LakesPool connection: clients come from the shared pool of the write database
  constructor(private readonly connection: LakesPool = new LakesPool()) {}

  /**
   * DB.transaction(work): runs `work` inside BEGIN ... COMMIT on one client, which every query made in
   * `work` uses. Throws what `work` throws, after ROLLBACK. Inside an open transaction: a savepoint instead.
   */
  async run<R>(work: () => Promise<R>): Promise<R> {
    const current = transactions.getStore();
    if (current?.open) return this.savepoint(current, work);

    const client = await this.connect();
    const context: TransactionContext = { client, open: true, savepoints: 0 };
    let broken = false;

    try {
      await this.command(client, 'BEGIN');
      const result = await transactions.run(context, work);
      await this.command(client, 'COMMIT');
      return result;
    } catch (error) {
      try {
        await this.command(client, 'ROLLBACK');
      } catch {
        // the client may still be inside the transaction: it is closed below, not given back
        broken = true;
      }
      throw error;
    } finally {
      // a query still running from the callback must not use the client once it is back in the pool
      context.open = false;
      // back to the pool, open, for the next query
      this.connection.release(client, broken);
    }
  }

  /**
   * DB.beginTransaction(): BEGIN, and every query made after it by the code that called it runs in
   * the transaction until DB.commit() or DB.rollBack(). Inside an open transaction it opens a nested
   * level instead (a savepoint), that the next DB.commit() / DB.rollBack() ends.
   */
  begin(): Promise<void> {
    const current = transactions.getStore();
    if (current?.open) return this.beginLevel(current);

    // entered before the first await, so the caller's code after `await DB.beginTransaction()` sees it
    const context: TransactionContext = { client: undefined as unknown as LakesTransactionClient, open: false, savepoints: 0, manual: true, levels: [], points: [] };
    transactions.enterWith(context);
    return this.open(context);
  }

  /** DB.commit(): COMMIT the transaction, or RELEASE the savepoint of the innermost nested level. */
  async commit(): Promise<void> {
    const context = this.current("commit");
    this.insideCallback(context, "commit");
    const level = context.levels?.pop();

    if (level !== undefined) {
      this.forgetAfter(context, level - 1);
      await this.command(context.client, `RELEASE SAVEPOINT ${savepointName(level)}`);
      return;
    }
    this.ownedByBegin(context, "commit");

    // whether COMMIT succeeds or fails, the transaction is over
    context.open = false;
    try {
      await this.command(context.client, 'COMMIT');
    } catch (error) {
      // the client may still be inside the transaction: closed, not given back
      this.connection.release(context.client, true);
      throw error;
    }
    this.connection.release(context.client);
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
        throw new LakesError(`LakesORM: DB.rollBack('${point}'): no such savepoint in the open transaction`);
      }
      // later savepoints are gone after ROLLBACK TO; the savepoint itself stays, to return to again
      this.forgetAfter(context, n);
      await this.command(context.client, `ROLLBACK TO SAVEPOINT ${point}`);
      return;
    }

    this.insideCallback(context, "rollBack");
    const level = context.levels?.pop();
    if (level !== undefined) {
      this.forgetAfter(context, level - 1);
      await this.command(context.client, `ROLLBACK TO SAVEPOINT ${savepointName(level)}`);
      await this.command(context.client, `RELEASE SAVEPOINT ${savepointName(level)}`);
      return;
    }
    this.ownedByBegin(context, "rollBack");

    context.open = false;
    try {
      await this.command(context.client, 'ROLLBACK');
    } catch (error) {
      // the client may still be inside the transaction: closed, not given back
      this.connection.release(context.client, true);
      throw error;
    }
    this.connection.release(context.client);
  }

  /** DB.savePoint(): a savepoint in the open transaction; DB.rollBack(point) returns to it. */
  async savePoint(): Promise<string> {
    const context = this.current("savePoint");
    const n = ++context.savepoints;
    await this.command(context.client, `SAVEPOINT ${savepointName(n)}`);
    (context.points ??= []).push(n);
    return savepointName(n);
  }

  // BEGIN, COMMIT, SAVEPOINT...: sent like any query, so a failure is a QueryError or a ConnectionError
  private async command(client: LakesTransactionClient, sql: string): Promise<void> {
    await this.connection.sendQuery(sql, [], client);
  }

  // the pool itself, even when called from code that ran in a transaction that has ended
  private connect(): Promise<LakesTransactionClient> {
    return this.connection.connectClient();
  }

  // a client of its own and BEGIN on it; a client whose BEGIN failed is closed
  private async open(context: TransactionContext): Promise<void> {
    const client = await this.connect();
    try {
      await this.command(client, 'BEGIN');
    } catch (error) {
      this.connection.release(client, true);
      throw error;
    }
    context.client = client;
    context.open = true;
  }

  // a nested DB.beginTransaction(): a savepoint, ended by the next DB.commit() / DB.rollBack()
  private async beginLevel(context: TransactionContext): Promise<void> {
    const n = ++context.savepoints;
    await this.command(context.client, `SAVEPOINT ${savepointName(n)}`);
    (context.levels ??= []).push(n);
  }

  // the open transaction of this code path, or a LakesError naming `method`
  private current(method: string): TransactionContext {
    const context = transactions.getStore();
    if (!context?.open) {
      throw new LakesError(`LakesORM: DB.${method}() without an open transaction; call DB.beginTransaction() first`);
    }
    return context;
  }

  // inside a DB.transaction() callback, DB.commit() / DB.rollBack() may end only the DB.beginTransaction()
  // levels opened in that callback: the callback's own savepoint (and what encloses it) ends with the callback
  private insideCallback(context: TransactionContext, method: string): void {
    const floor = context.scopes?.at(-1);
    if (floor !== undefined && (context.levels?.length ?? 0) <= floor) {
      throw new LakesError(`LakesORM: DB.${method}() inside a DB.transaction() callback can only end a DB.beginTransaction() made in that callback; the callback commits when it returns and rolls back when it throws`);
    }
  }

  // DB.commit() / DB.rollBack() end only a transaction DB.beginTransaction() opened
  private ownedByBegin(context: TransactionContext, method: string): void {
    if (!context.manual) {
      throw new LakesError(`LakesORM: DB.${method}() cannot end a DB.transaction(): it commits when its callback returns and rolls back when it throws`);
    }
  }

  // the callback's work can't be released when the transaction it ran in has already ended
  private stillOpen(context: TransactionContext): void {
    if (!context.open) {
      throw new LakesError("LakesORM: the transaction ended inside a DB.transaction() callback; its work is not committed");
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
    await this.command(context.client, `SAVEPOINT ${name}`);

    // the DB.beginTransaction() levels open when the callback starts: it can't end them
    (context.scopes ??= []).push(context.levels?.length ?? 0);

    try {
      const result = await work();
      this.stillOpen(context);
      await this.command(context.client, `RELEASE SAVEPOINT ${name}`);
      return result;
    } catch (error) {
      // the transaction already ended: its client is back in the pool and must not be used
      if (!context.open) throw error;
      try {
        await this.command(context.client, `ROLLBACK TO SAVEPOINT ${name}`);
      } catch (rollbackError) {
        // the callback's error is the one to report; the outer transaction can't commit after this anyway
        lakesLogger().error(`LakesORM: ROLLBACK TO SAVEPOINT ${name} failed`, rollbackError);
      }
      throw error;
    } finally {
      context.scopes?.pop();
      // DB.savePoint() points and levels opened inside the callback ended with its savepoint
      this.forgetAfter(context, n - 1);
    }
  }
}
