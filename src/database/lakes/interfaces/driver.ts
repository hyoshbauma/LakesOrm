// driver.ts: what the builders send their queries through
import type { LakesPool } from '../pools/lakes-pool';

/** What a query gives back, whatever the driver: its rows, and how many rows it wrote (null when the driver doesn't say). */
export interface LakesResult {
    rows: any[];
    rowCount: number | null;
}

/**
 * Where a query runs: a pool, or one connection of it. A query of several statements may give one
 * result per statement.
 */
export interface LakesClient {
    query(sql: string, params?: unknown[]): Promise<LakesResult | LakesResult[]>;
}

/**
 * The connection of a transaction, out of the pool until it is given back with release(): pg's
 * PoolClient for PostgreSQL. A `broken` connection (its ROLLBACK or COMMIT failed) is closed instead.
 */
export interface LakesTransactionClient extends LakesClient {
    release(broken?: boolean | Error): void;
}

/** The connection of a builder: its driver and where its writes and reads run. */
export interface LakesOrm 
{
    /** DB_DRIVER: pgsql, the only driver supported. */
    driver: string
    /** Where queries run: the shared pool, or the client of the open DB.transaction(). */
    db: LakesPool | LakesTransactionClient
    /**
     * Where a read (a SELECT) runs: the next read replica of database-config.ts, or `db` when there is
     * none, inside a transaction, or when it is left out (a fake driver in tests).
     */
    read?: LakesPool | LakesTransactionClient
}
