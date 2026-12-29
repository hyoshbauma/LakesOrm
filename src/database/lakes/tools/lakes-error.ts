import type { DriverError } from '../interfaces/errors';
// lakes-error.ts
//
// Every error LakesORM throws is a LakesError, so an application can tell them apart:
//
//   try { await userTable.create({ ... }); }
//   catch (error) {
//     if (error instanceof QueryError && error.code === '23505') { ... }   // the email is taken
//   }

/** Base class of every error LakesORM throws. `cause` keeps the original error, when there is one. */
export class LakesError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message.startsWith('LakesORM: ') ? message : `LakesORM: ${message}`, options);
    this.name = new.target.name;
  }
}

/** The environment or the setup is wrong: DATABASE_URL, DB_DRIVER, APP_KEY, the project files. */
export class ConfigurationError extends LakesError {}

/** PostgreSQL could not be reached, or refused the connection. */
export class ConnectionError extends LakesError {
  /** The driver's error code, such as ECONNREFUSED or 28P01. */
  readonly code?: string;

  constructor(message: string, options: { cause?: unknown; code?: string } = {}) {
    super(message, { cause: options.cause });
    this.code = options.code;
  }
}

/** PostgreSQL rejected a query. The parameters are left out of the message: they can hold personal data. */
export class QueryError extends LakesError {
  /** The SQL that failed, with $1, $2... placeholders. */
  readonly sql?: string;
  /** The PostgreSQL error code (SQLSTATE), such as 23505 for a unique violation. */
  readonly code?: string;
  /** PostgreSQL's details, as sent: they can include the values involved. */
  readonly detail?: string;
  readonly table?: string;
  readonly column?: string;
  readonly constraint?: string;

  constructor(message: string, fields: {
    cause?: unknown; sql?: string; code?: string; detail?: string; table?: string; column?: string; constraint?: string;
  } = {}) {
    super(message, { cause: fields.cause });
    this.sql = fields.sql;
    this.code = fields.code;
    this.detail = fields.detail;
    this.table = fields.table;
    this.column = fields.column;
    this.constraint = fields.constraint;
  }
}

const NETWORK_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'ETIMEDOUT', 'EHOSTUNREACH', 'EAI_AGAIN', 'EPIPE']);
// SQLSTATE classes about the connection itself: 08 connection exception, 28 authentication, 3D unknown database, 57P server shutdown
const CONNECTION_SQLSTATES = /^(08|28|3D|57P0[1-3])/;
const NETWORK_MESSAGES = /Connection terminated|timeout exceeded when trying to connect|connect ECONNREFUSED/i;

// the TLS errors of a connection made with SSL_MODE / SSL_PATH (node's tls codes), and pg's error for a server without SSL
const TLS_UNTRUSTED_CODES = new Set([
  'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'CERT_UNTRUSTED', 'CERT_SIGNATURE_FAILURE', 'CERT_REJECTED',
]);
const TLS_DATE_CODES = new Set(['CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID']);
const TLS_HOST_CODES = new Set(['ERR_TLS_CERT_ALTNAME_INVALID', 'HOSTNAME_MISMATCH']);
const NO_SSL_SERVER = /server does not support SSL connections/i;

// what to do about a TLS failure; undefined for any other error
function tlsReason(error: DriverError): string | undefined {
  const code = error.code ?? '';
  if (TLS_UNTRUSTED_CODES.has(code)) {
    return `the server's SSL certificate could not be verified (${code}): set SSL_PATH to the CA certificate that signed it (.pem or .crt)`;
  }
  if (TLS_HOST_CODES.has(code)) {
    return "the server's SSL certificate is not for this host name: connect with a host name the certificate names";
  }
  if (TLS_DATE_CODES.has(code)) {
    return `the server's SSL certificate is not valid now (${code}): the server needs a new certificate`;
  }
  if (NO_SSL_SERVER.test(error.message ?? '')) {
    return 'the server does not accept SSL connections: turn SSL on in PostgreSQL, or set SSL_MODE=false';
  }
  return undefined;
}

function isPostgresError(error: DriverError): boolean {
  return typeof error.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code) && typeof error.severity === 'string';
}

function isConnectionError(error: DriverError): boolean {
  return (error.code !== undefined && NETWORK_CODES.has(error.code))
    || (isPostgresError(error) && CONNECTION_SQLSTATES.test(error.code!))
    || NETWORK_MESSAGES.test(error.message ?? '');
}

/** host:port/database of a connection string, without the user name or password. */
export function describeDatabase(connectionString?: string): string {
  if (!connectionString) return 'the database';
  try {
    const url = new URL(connectionString);
    const database = url.pathname.replace(/^\//, '');
    return `${url.hostname}${url.port ? `:${url.port}` : ''}${database ? `/${database}` : ''}`;
  } catch {
    return 'the database in DATABASE_URL';
  }
}

function queryMessage(error: DriverError): string {
  const where = error.table ? ` on ${error.table}` : '';
  const constraint = error.constraint ? ` (constraint ${error.constraint})` : '';

  switch (error.code) {
    case '23505': return `a row with the same value already exists${where}${constraint}: the column must be unique`;
    case '23503': return `the row points to a row that does not exist, or is still pointed to by another row${where}${constraint}`;
    case '23502': return `${error.column ? `column ${error.column}` : 'a column'} cannot be null${where}: give it a value or a default`;
    case '23514': return `a value breaks a CHECK rule${where}${constraint}`;
    // class 22 (data exceptions): pg's text quotes the rejected value, which must not reach a message;
    // it stays on the error's cause
    case '22P02': return `a value has the wrong type for its column${where}`;
    case '22001': return `a value is too long for its column${where}`;
    case '22003': return `a number is out of range for its column${where}`;
    case '22007':
    case '22008': return `a date or time value is not valid${where}`;
    case '42P01': return `${error.message}: create the table first (bun lakes migrate -u)`;
    case '42703': return `${error.message}: the model's interface and the table's columns differ (run the pending migrations?)`;
    case '42601': return `the SQL is not valid: ${error.message}`;
    case '40P01': return `deadlock: the query was cancelled to let another transaction finish; it can be run again`;
    case '57014': return `the query was cancelled (statement timeout?): ${error.message}`;
    default: return error.code?.startsWith('22') ? `a value is not valid for its column${where} (SQLSTATE ${error.code})` : error.message;
  }
}

// the driver's text of a data exception quotes the rejected value
function quotesValue(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code.startsWith('22');
}

/**
 * The error to throw for a failure of the driver: a ConnectionError, a QueryError, or the error
 * itself when it is already a LakesError or is not the driver's (an application's own error).
 */
export function toLakesOrmError(error: unknown, context: { sql?: string; connectionString?: string } = {}): unknown {
  if (error instanceof LakesError || !(error instanceof Error)) return error;
  const driverError = error as unknown as DriverError;

  const tls = tlsReason(driverError);
  if (tls) {
    return new ConnectionError(`could not connect to PostgreSQL at ${describeDatabase(context.connectionString)}: ${tls}`,
      { cause: error, code: driverError.code });
  }

  if (isConnectionError(driverError)) {
    const target = describeDatabase(context.connectionString);
    // pg's connectionTimeoutMillis: no connection came within CONNECTION_WAIT_TIME
    if (/timeout exceeded when trying to connect/i.test(driverError.message)) {
      return new ConnectionError(
        `no connection to PostgreSQL at ${target} was free within the wait time: all CONNECTION_LIMIT connections stayed busy, `
        + `or the server did not answer. Raise CONNECTION_LIMIT or CONNECTION_WAIT_TIME (a number of seconds, or 'infinite') in .env`,
        { cause: error, code: driverError.code },
      );
    }
    const reason = driverError.code === '28P01' ? 'the user name or password is wrong'
      : driverError.code === '3D000' ? 'the database does not exist'
      : driverError.code === 'ECONNREFUSED' ? 'the connection was refused (no server listening on that host and port)'
      // pg_hba.conf only accepts SSL connections from this host
      : driverError.code === '28000' && /no encryption/i.test(driverError.message) ? `${driverError.message}: the server requires SSL, set SSL_MODE=true`
      // a host with several addresses (localhost: ::1 and 127.0.0.1) fails with an AggregateError without a message
      : driverError.message || (error instanceof AggregateError ? (error.errors[0] as Error | undefined)?.message : undefined) || driverError.code || 'unknown error';
    return new ConnectionError(
      `could not connect to PostgreSQL at ${target}: ${reason}. Check DATABASE_URL (or src/database/lakes/database-config.ts) and that the server is running`,
      { cause: error, code: driverError.code },
    );
  }

  if (isPostgresError(driverError)) {
    const hint = driverError.hint ? ` Hint: ${driverError.hint}` : '';
    return new QueryError(`query failed: ${queryMessage(driverError)}.${hint}`, {
      cause: error,
      sql: context.sql,
      code: driverError.code,
      detail: driverError.detail,
      table: driverError.table,
      column: driverError.column,
      constraint: driverError.constraint,
    });
  }

  return error;
}

// what the CLI prints for a failure: the message of an error LakesORM explains, with what caused it;
// the whole error, stack included, for anything unexpected
export function describeFailure(error: unknown): string {
  if (!(error instanceof LakesError)) return error instanceof Error ? (error.stack ?? error.message) : String(error);

  const cause = error.cause instanceof Error && !quotesValue(error.cause) && !error.message.includes(error.cause.message) ? `\n  caused by: ${error.cause.message}` : '';
  const sql = 'sql' in error && typeof error.sql === 'string' ? `\n  SQL: ${error.sql.replace(/\s+/g, ' ').trim()}` : '';
  return `${error.message}${sql}${cause}`;
}
