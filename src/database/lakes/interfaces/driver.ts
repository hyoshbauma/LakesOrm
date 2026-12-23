
import type { PoolClient } from 'pg';
import type { LakesPool } from '../builder/lakes-pool';

export interface LakesOrm 
{
    driver: string
    /** Where queries run: the shared pool, or the client of the open DB.transaction(). */
    db: LakesPool | PoolClient
}