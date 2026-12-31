// mysql-pool.ts
import { ConfigurationError } from '../tools/lakes-error';
import { isSqliteFile, sqlitePrefixError } from './sqlite-path';
import type { DriverPool, LakesPoolSettings, LakesPoolWaitTime, PoolDriver } from '../interfaces/pool';

/**
 * The connections to a MySQL server (DB_DRIVER=mysql): the place of MySQL among LakesPool's drivers.
 * MySQL is not supported yet: DB_DRIVER=mysql is a ConfigurationError at the first query, and opening a pool
 * for it is one too. Its settings are kept here so that supporting it is a driver, not a change to LakesPool.
 */
export class MySqlPool {
  static readonly driver = 'mysql';
  static readonly label = 'MySQL';
  static readonly supported = false;
  /** 10 seconds; CONNECTION_WAIT_TIME does not change it. */
  static readonly defaultWaitTime: LakesPoolWaitTime = 10;
  static readonly waitTimeSetting = false;
  static readonly singleDatabase = false;

  private constructor() {}

  static checkUrl(connectionString: string): void {
    if (sqlitePrefixError(connectionString) || isSqliteFile(connectionString)) {
      throw new ConfigurationError("LakesORM: DATABASE_URL is a SQLite file but DB_DRIVER is 'mysql': set DB_DRIVER=sqlite, with DATABASE_URL=./database.db");
    }
  }

  static open(_settings: LakesPoolSettings): DriverPool {
    throw new ConfigurationError(
      "LakesORM: DB_DRIVER 'mysql' is not supported yet; LakesORM runs on PostgreSQL or SQLite: set DB_DRIVER=pgsql or DB_DRIVER=sqlite"
    );
  }
}

MySqlPool satisfies PoolDriver;
