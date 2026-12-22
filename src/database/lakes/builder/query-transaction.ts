import type { PoolClient } from "pg";
import { Database } from "./database";


/**
 * Defines the types of operations that can occur within a transaction.
 */
type TransactionOperation = (client: PoolClient) => Promise<void>;

// The Transaction Manager Class
export class TransactionBuilder extends Database {

    private client: PoolClient | null = null;
    private operations: TransactionOperation[] = [];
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
        return this.client = await this.postgres!.connect();
    }

    /**
     * Adds a query/operation to the list of pending execution steps.
     * @param operation The async function to execute.
     */
    public addOperation(operation: TransactionOperation): this {
        if (!this.isTransactionActive) {
            throw new Error("Transaction must be started before adding operations.");
        }
        this.operations.push(operation);
        return this;
    }

    /**
     * Runs the queued operations in one transaction: BEGIN, each operation in
     * order, then COMMIT; if one throws, ROLLBACK and the error is thrown again.
     * Only query builders have execute(); a transaction is committed.
     * @returns `{ success: true, message: 'Transaction completed.' }`
     */
    public async commit(): Promise<{ success: true; message: string }> {

        let failedRollback: Error | undefined;

        // reuse the client acquired by begin()
        this.client = this.client ?? await this.getPoolClient();
        
        // 1. Start the transaction
        try {
            await this.client.query('BEGIN');
            this.isTransactionActive = true;

            // 2. Execute all queued operations sequentially
            for (const operation of this.operations) {
                // The operation must handle its own execution and potential error throwing
                await operation(this.client);
            }

            // 3. If successful, commit the transaction
            await this.client.query('COMMIT');
            console.log("Transaction successfully committed.");
            return { success: true, message: "Transaction completed." };

        } catch (error) {

            // 4. If any operation fails, roll back the transaction
            console.error("Transaction failed. Initiating ROLLBACK:", error);

            try {

                await this.client.query('ROLLBACK');
                console.log("Transaction successfully rolled back.");

            } catch (rollbackError) {
                // Handle potential error during rollback (rare, but possible)
                console.error("CRITICAL: Failed to rollback transaction:", rollbackError);
                failedRollback = rollbackError as Error;
            }


            console.error(`Transaction failed and was rolled back: ${error}`);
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
            this.operations = [];
        }
    }
}
