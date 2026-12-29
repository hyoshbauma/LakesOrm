// dialects.ts: the SQL dialect of each driver
import type { Dialect } from '../interfaces/dialect';
import { PgDialect } from './pg-dialect';

const postgres = new PgDialect();

/**
 * The dialect of a driver: PostgreSQL's for pgsql, and when the driver is not set or not supported
 * (building SQL needs no driver; running it fails at the first query on the missing or unsupported driver).
 */
export function dialectFor(_driver: string | undefined): Dialect {
  return postgres;
}
