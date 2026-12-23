
import type { Pool, PoolClient } from 'pg';

export interface LakesOrm 
{
    driver: string
    /** Where queries run: the shared pool, or the client of the open DB.transaction(). */
    db: Pool | PoolClient
}