// dialects.ts: the SQL dialect of each driver
import type { Dialect } from '../interfaces/dialect';
import { PgDialect } from './pg-dialect';
import { SqliteDialect } from './sqlite-dialect';

const postgres = new PgDialect();
const sqlite = new SqliteDialect();

/**
 * The dialect of a driver: SQLite's for sqlite; PostgreSQL's for pgsql, and when the driver is not set or not
 * supported (building SQL needs no driver; running it fails at the first query on the missing or unsupported driver).
 */
export function dialectFor(driver: string | undefined): Dialect {
  return driver === 'sqlite' ? sqlite : postgres;
}
