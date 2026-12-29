// query-transaction.ts
// TransactionBuilder: operations queued with addOperation() (and savepoints) that commit() runs in one
// transaction on one client; build() prints the SQL without running it.
import type { LakesTransactionClient } from "../interfaces/driver";
import { LakesPool, transactionOperations } from "../pools/lakes-pool";
import { lakesLogger } from "../tools/lakes-logger";
import type { BuiltQuery } from "../interfaces/structure";
import { LakesError, toLakesOrmError } from "../tools/lakes-error";


/**
 * An operation queued in a TransactionBuilder: it sends its queries with `client.query(sql, params)`.
 */
type TransactionOperation = (client: LakesTransactionClient) => Promise<void>;

// what commit() runs, in order: an operation, or a savepoint made by savePoint()
type TransactionStep = { operation: TransactionOperation } | { savepoint: string };

// A transaction built step by step: begin(), addOperation() / savePoint(), then commit()
export class TransactionBuilder {

    private client: LakesTransactionClient | null = null;
    private steps: TransactionStep[] = [];
    private savepoints = 0;
    private isTransactionActive: boolean = false;

    // the pool of DATABASE_URL, from the connection: a builder is never given a pool
    private readonly connection = new LakesPool();

    /**
     * Starts the queue: addOperation() and savePoint() need it. BEGIN itself is sent by commit().
     */
    async begin(): Promise<void>{
        // no connection is taken yet: commit() takes one and always gives it back, so code that throws
        // between begin() and commit() leaves no connection out of the pool
        this.isTransactionActive = true;
    }

    // a client of its own from the pool, kept in this.client until commit() gives it back
    private async getPoolClient (): Promise<LakesTransactionClient>{
        return this.client = await this.connection.connectClient();
    }

    /**
     * Adds a query/operation to the list of pending execution steps. Inside it, send every query with
     * `c.query(sql, params)`: SQL from a builder's build(), or SQL written by hand. Any other ORM query
     * (userTable.create(), a builder's execute(), DB.rawQuery(), DB.transaction()) would run outside
     * the transaction, so it throws.
     * @param operation The async function to execute.
     */
    public addOperation(operation: TransactionOperation): this {
        if (!this.isTransactionActive) {
            throw new LakesError("Transaction must be started before adding operations.");
        }
        this.steps.push({ operation });
        return this;
    }

    /**
     * Marks a point between the queued operations (a SAVEPOINT). If an operation after it fails,
     * commit() undoes only what ran after the last point reached, COMMITs everything before it,
     * and still throws the error:
     *
     *   tx.addOperation(createUser);
     *   tx.savePoint();
     *   tx.addOperation(writeAudit);   // if it fails, the user is still saved
     *   await tx.commit();
     */
    public savePoint(): this {
        if (!this.isTransactionActive) {
            throw new LakesError("Transaction must be started before adding a savepoint.");
        }
        this.steps.push({ savepoint: `lakes_savepoint_${++this.savepoints}` });
        return this;
    }

    /**
     * Prints the SQL commit() would send, one statement per line, without running anything,
     * and returns the same lines:
     *
     *   await tx.build();
     *   // BEGIN
     *   // INSERT INTO users (email) VALUES ($1) -- params: ["john@doe.com"]
     *   // SAVEPOINT lakes_savepoint_1
     *   // COMMIT
     *
     * Each operation runs against a stand-in connection that records its queries and answers
     * every one with no rows; nothing is sent to the database and the queue is kept for commit().
     * An operation that reads a row from a result (rows[0].id) gets undefined, so build() may
     * show it differently from commit(); one that throws makes build() throw.
     */
    public async build(): Promise<string> {
        const queries: BuiltQuery[] = [{ sql: 'BEGIN', params: [] }];
        const recorder = {
            async query(text: string | { text: string; values?: unknown[] }, values?: unknown[]) {
                const sql = typeof text === 'string' ? text : text.text;
                const params = (typeof text === 'string' ? values : text.values ?? values) ?? [];
                queries.push({ sql, params: [...params] });
                return { rows: [], rowCount: 0, fields: [], command: '', oid: 0 };
            },
            release() {},
        } as unknown as LakesTransactionClient;

        let operations = 0;
        for (const step of this.steps) {
            if ('savepoint' in step) {
                queries.push({ sql: `SAVEPOINT ${step.savepoint}`, params: [] });
                continue;
            }
            operations++;
            try {
                await this.runOperation(step.operation, recorder);
            } catch (error) {
                throw new LakesError(`LakesORM: tx.build(): operation ${operations} threw without a database: ${(error as Error).message}`, { cause: error });
            }
        }

        queries.push({ sql: 'COMMIT', params: [] });

        const lines: string[] = [];
        for (const { sql, params } of queries) {
            const line = sql.replace(/\s+/g, ' ').trim() + (params.length ? ` -- params: ${JSON.stringify(params, (_, value) => typeof value === 'bigint' ? value.toString() : value)}` : '');
            lakesLogger().info(line);
            lines.push(line);
        }
        return lines.join('\n');
    }

    /**
     * Runs the queued operations in one transaction: BEGIN, each operation in
     * order, then COMMIT; if one throws, ROLLBACK and the error is thrown again.
     * After a savePoint(), a failure undoes only what ran after the last point reached,
     * and what ran before it is committed; the error is still thrown.
     * Only query builders have execute(); a transaction is committed.
     * @returns `{ success: true, message: 'Transaction completed.' }`
     */
    public async commit(): Promise<{ success: true; message: string }> {

        // the last savepoint reached, and whether COMMIT itself was sent
        let lastSavepoint: string | undefined;
        let committing = false;
        // set when ROLLBACK failed: the client may still be inside the transaction
        let broken = false;

        // one connection for the whole transaction, given back in finally
        this.client = this.client ?? await this.getPoolClient();
        
        // 1. Start the transaction
        try {
            await this.command('BEGIN');
            this.isTransactionActive = true;

            // 2. Execute all queued operations sequentially
            for (const step of this.steps) {
                if ('savepoint' in step) {
                    await this.command(`SAVEPOINT ${step.savepoint}`);
                    lastSavepoint = step.savepoint;
                } else {
                    // The operation must handle its own execution and potential error throwing
                    await this.runOperation(step.operation, this.reportingErrors(this.client));
                }
            }

            // 3. If successful, commit the transaction
            committing = true;
            await this.command('COMMIT');
            lakesLogger().info("Transaction successfully committed.");
            return { success: true, message: "Transaction completed." };

        } catch (error) {

            // 4. If any operation fails: keep the work before the last savepoint reached, if any;
            //    otherwise (or if that fails) roll back the whole transaction
            lakesLogger().error("Transaction failed:", error);

            const kept = lastSavepoint !== undefined && !committing && await this.keepUntil(lastSavepoint);

            if (!kept) {
                try {
                    await this.command('ROLLBACK');
                    lakesLogger().info("Transaction successfully rolled back.");
                } catch (rollbackError) {
                    // the client may still be inside the transaction: it is closed below, not given back
                    broken = true;
                    lakesLogger().error("CRITICAL: Failed to rollback transaction:", rollbackError);
                }
            }

            throw error;

        } finally {
            // back to the pool, open, for the next query
            if (this.client) {
                this.connection.release(this.client, broken);
                this.client = null;
            }

            // Reset state regardless of success or failure
            this.isTransactionActive = false;
            this.steps = [];
            this.savepoints = 0;
        }
    }

    // BEGIN, COMMIT, SAVEPOINT...: sent like any query, so a failure is a QueryError or a ConnectionError
    private async command(sql: string): Promise<void> {
        await this.connection.sendQuery(sql, [], this.client!);
    }

    // only the operation's c.query() reaches the transaction: any other ORM query made inside it throws
    private runOperation(operation: TransactionOperation, client: LakesTransactionClient): Promise<void> {
        return transactionOperations.run(true, () => operation(client));
    }

    // the client an operation receives: a query PostgreSQL rejects comes back as a QueryError with its SQL
    private reportingErrors(client: LakesTransactionClient): LakesTransactionClient {
        return new Proxy(client, {
            get(target, property, receiver) {
                if (property !== 'query') return Reflect.get(target, property, receiver);
                return async (...args: unknown[]) => {
                    try {
                        return await (target.query as (...a: unknown[]) => Promise<unknown>)(...args);
                    } catch (error) {
                        const query = args[0] as string | { text?: string };
                        throw toLakesOrmError(error, { sql: typeof query === 'string' ? query : query?.text });
                    }
                };
            },
        });
    }

    // undo what ran after the savepoint and COMMIT the rest; false when that fails (then ROLLBACK everything)
    private async keepUntil(savepoint: string): Promise<boolean> {
        try {
            await this.command(`ROLLBACK TO SAVEPOINT ${savepoint}`);
            await this.command('COMMIT');
            lakesLogger().info(`Transaction rolled back to ${savepoint}; the operations before it were committed.`);
            return true;
        } catch (keepError) {
            lakesLogger().error(`Could not keep the work before ${savepoint}; rolling back everything:`, keepError);
            return false;
        }
    }
}
