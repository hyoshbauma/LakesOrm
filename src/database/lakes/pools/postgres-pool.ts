// postgres-pool.ts
import { Pool, type PoolConfig } from 'pg';
import { readFileSync } from 'node:fs';
import { X509Certificate } from 'node:crypto';
import path from 'node:path';
import { ConfigurationError } from '../tools/lakes-error';
import { isSqliteFile, sqlitePrefixError } from './sqlite-path';
import type { DriverPool, LakesPoolSettings, LakesPoolWaitTime, PoolDriver } from '../interfaces/pool';

/**
 * The connections to a PostgreSQL server (DB_DRIVER=pgsql): pg's Pool, with the settings LakesPool gives it.
 * LakesPool runs it like every other driver's pool: what is PostgreSQL's own is here (the pg options, SSL).
 */
export class PostgresPool extends Pool implements DriverPool {
  static readonly driver = 'pgsql';
  static readonly label = 'PostgreSQL';
  static readonly supported = true;
  /** No limit: a query waits for a connection as long as it takes, unless CONNECTION_WAIT_TIME is set. */
  static readonly defaultWaitTime: LakesPoolWaitTime = 'infinite';
  static readonly waitTimeSetting = true;
  static readonly singleDatabase = false;

  /** The extensions SSL_PATH accepts. */
  static readonly SSL_EXTENSIONS = ['.pem', '.crt'];

  // a postgres:// URL that can't be parsed would be a TypeError at the first query; the message leaves the URL
  // out, since it holds the password
  static checkUrl(connectionString: string): void {
    if (sqlitePrefixError(connectionString) || isSqliteFile(connectionString)) {
      throw new ConfigurationError("LakesORM: DATABASE_URL is a SQLite file but DB_DRIVER is 'pgsql': set DB_DRIVER=sqlite, with DATABASE_URL=./database.db");
    }
    if (!/^postgres(ql)?:\/\//i.test(connectionString)) return;
    try {
      new URL(connectionString);
    } catch {
      throw new ConfigurationError(
        "LakesORM: DATABASE_URL is not a valid URL: percent-encode the special characters of the user name and password "
        + "(# as %23, / as %2F, @ as %40, : as %3A)"
      );
    }
  }

  static open(settings: LakesPoolSettings): PostgresPool {
    return new PostgresPool(PostgresPool.options(settings));
  }

  /** What pg's Pool gets from LakesORM's settings. */
  static options(settings: LakesPoolSettings): PoolConfig {
    return {
      connectionString: settings.connectionString,
      max: settings.size,
      // pg counts in milliseconds, and 0 is its 'no limit'
      connectionTimeoutMillis: settings.waitTime === 'infinite' ? 0 : Math.round(settings.waitTime * 1000),
      // 0: an idle connection is never closed for being idle (pg closes it after 10 s by default)
      idleTimeoutMillis: settings.stayOpen ? 0 : 10_000,
      keepAlive: settings.keepAlive,
      allowExitOnIdle: settings.exitWhenIdle,
      // not set: pg's own default (no SSL, unless the URL has sslmode=...); sslmode in the URL comes first.
      // With SSL_PATH, the server's certificate is verified against that CA certificate.
      ...(settings.sslPath ? { ssl: { ca: PostgresPool.certificate(settings.sslPath) } }
        : settings.ssl !== undefined && { ssl: settings.ssl }),
    };
  }

  /**
   * The CA certificate at `file` (SSL_PATH), in PEM, what pg takes. The file is a .pem or a .crt, holding
   * the certificate(s) in PEM or one in DER (binary, common for .crt), which is turned into PEM. Another
   * extension, a file that can't be read, or one that holds no certificate is a ConfigurationError that names it.
   */
  static certificate(file: string): string {
    const extension = path.extname(file).toLowerCase();
    if (!PostgresPool.SSL_EXTENSIONS.includes(extension)) {
      throw new ConfigurationError(`LakesORM: SSL_PATH: ${file} must be a .pem or .crt certificate file`);
    }

    let content: Buffer;
    try {
      content = readFileSync(file);
    } catch {
      throw new ConfigurationError(`LakesORM: SSL_PATH: no certificate file can be read at ${file}; check the path (relative to the project's folder)`);
    }

    const text = content.toString('utf8');
    if (text.includes('-----BEGIN CERTIFICATE-----')) return text;

    // DER: one binary certificate, checked by parsing it
    try {
      new X509Certificate(content);
    } catch {
      throw new ConfigurationError(`LakesORM: SSL_PATH: ${file} holds no certificate (PEM with -----BEGIN CERTIFICATE-----, or DER)`);
    }
    const lines = content.toString('base64').match(/.{1,64}/g) ?? [];
    return `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----\n`;
  }
}

PostgresPool satisfies PoolDriver;
