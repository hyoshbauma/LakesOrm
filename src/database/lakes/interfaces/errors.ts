// what the pg driver and Node's network layer put on their errors
export interface DriverError {
  message: string;
  // the error's class: SQLiteError for bun:sqlite
  name?: string;
  // SQLite's extended result code (bun:sqlite)
  errno?: number;
  // a SQLSTATE (23505) or a Node code (ECONNREFUSED, SELF_SIGNED_CERT_IN_CHAIN)
  code?: string;
  // set by PostgreSQL only: ERROR, FATAL...
  severity?: string;
  // PostgreSQL's details: may hold the values of the row, so never copied into a message
  detail?: string;
  hint?: string;
  // where a constraint error happened
  table?: string;
  column?: string;
  constraint?: string;
  // the server a network error was about
  address?: string;
  port?: number;
  hostname?: string;
}
