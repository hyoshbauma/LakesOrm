import type { PoolClient } from "pg";
import { Database } from "./database";
import type { BuiltQuery } from "../interfaces/structure";
import { LakesOrmError, toLakesOrmError } from "../errors";


/**
 * Defines the types of operations that can occur within a transaction.
 */
type TransactionOperation = (client: PoolClient) => Promise<void>;

// what commit() runs, in order: an operation, or a savepoint made by savePoint()
type TransactionStep = { operation: TransactionOperation } | { savepoint: string };

// The Transaction Manager Class
export class TransactionBuilder extends Database {

    private client: PoolClient | null = null;
    private steps: TransactionStep[] = [];
    private savepoints = 0;
    private isTransactionActive: boolean = false;

    /**
     * @param client The active PostgreSQL client connection to use for the transaction.
     */
    constructor() {
        super();
    }

    /**
     *  Start the transaction
     */
    async begin(): Promise<void>{
        this.isTransactionActive = true;
        // a second begin() keeps the client it already holds
        if (!this.client) await this.getPoolClient();
    }

    /**
     *  Acquire a client from the pool
     * @param PoolClient The async function to get PoolClient.
     */
    private async getPoolClient (): Promise<PoolClient>{
        const pool = this.postgres;
        if (!pool) throw new LakesOrmError("TransactionBuilder has no connection pool: check DB_CONNECTION and DATABASE_URL");
        return this.client = await this.connectClient(pool);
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
            throw new LakesOrmError("Transaction must be started before adding operations.");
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
            throw new LakesOrmError("Transaction must be started before adding a savepoint.");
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
        } as unknown as PoolClient;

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
                throw new LakesOrmError(`LakesORM: tx.build(): operation ${operations} threw without a database: ${(error as Error).message}`, { cause: error });
            }
        }

        queries.push({ sql: 'COMMIT', params: [] });

        const lines: string[] = [];
        for (const { sql, params } of queries) {
            const line = sql.replace(/\s+/g, ' ').trim() + (params.length ? ` -- params: ${JSON.stringify(params, (_, value) => typeof value === 'bigint' ? value.toString() : value)}` : '');
            console.log(line);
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

        let failedRollback: Error | undefined;
        // the last savepoint reached, and whether COMMIT itself was sent
        let lastSavepoint: string | undefined;
        let committing = false;

        // reuse the client acquired by begin()
        this.client = this.client ?? await this.getPoolClient();
        
        // 1. Start the transaction
        try {
            await this.client.query('BEGIN');
            this.isTransactionActive = true;

            // 2. Execute all queued operations sequentially
            for (const step of this.steps) {
                if ('savepoint' in step) {
                    await this.client.query(`SAVEPOINT ${step.savepoint}`);
                    lastSavepoint = step.savepoint;
                } else {
                    // The operation must handle its own execution and potential error throwing
                    await this.runOperation(step.operation, this.reportingErrors(this.client));
                }
            }

            // 3. If successful, commit the transaction
            committing = true;
            await this.client.query('COMMIT');
            console.log("Transaction successfully committed.");
            return { success: true, message: "Transaction completed." };

        } catch (error) {

            // 4. If any operation fails: keep the work before the last savepoint reached, if any;
            //    otherwise (or if that fails) roll back the whole transaction
            console.error("Transaction failed:", error);

            const kept = lastSavepoint !== undefined && !committing && await this.keepUntil(lastSavepoint);

            if (!kept) {
                try {
                    await this.client.query('ROLLBACK');
                    console.log("Transaction successfully rolled back.");
                } catch (rollbackError) {
                    // Handle potential error during rollback (rare, but possible)
                    console.error("CRITICAL: Failed to rollback transaction:", rollbackError);
                    failedRollback = rollbackError as Error;
                }
            }

            throw error;

        } finally {
            // Release the client back to the pool
            if (this.client) {
                // a client whose ROLLBACK failed may still be inside the transaction:
                // given the error, pg-pool destroys it instead of lending it again
                this.client.release(failedRollback);
                this.client = null;
            }

            // Reset state regardless of success or failure
            this.isTransactionActive = false;
            this.steps = [];
            this.savepoints = 0;
        }
    }

    // only the operation's c.query() reaches the transaction: any other ORM query made inside it throws
    private runOperation(operation: TransactionOperation, client: PoolClient): Promise<void> {
        return Database.transactionOperations.run(true, () => operation(client));
    }

    // the client an operation receives: a query PostgreSQL rejects comes back as a QueryError with its SQL
    private reportingErrors(client: PoolClient): PoolClient {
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
            await this.client!.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
            await this.client!.query('COMMIT');
            console.log(`Transaction rolled back to ${savepoint}; the operations before it were committed.`);
            return true;
        } catch (keepError) {
            console.error(`Could not keep the work before ${savepoint}; rolling back everything:`, keepError);
            return false;
        }
    }
}
