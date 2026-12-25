
import type { PoolClient } from 'pg';
import type { LakesPool } from '../tools/lakes-pool';

export interface LakesOrm 
{
    driver: string
    /** Where queries run: the shared pool, or the client of the open DB.transaction(). */
    db: LakesPool | PoolClient
    /**
     * Where a read (a SELECT) runs: the next read replica of database-config.ts, or `db` when there is
     * none, inside a transaction, or when it is left out (a fake driver in tests).
     */
    read?: LakesPool | PoolClient
}