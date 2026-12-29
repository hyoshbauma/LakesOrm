// lakes-logger.ts
//
// Where LakesORM's messages go: progress of the CLI and of migrations, TransactionBuilder's report,
// and warnings (APP_KEY not set...). The console by default; an application can send them to its
// own logger, or turn them off:
//
//   setLakesLogger({ info: (m) => log.info(m), warn: (m, e) => log.warn(m, e), error: (m, e) => log.error(m, e) });
//   setLakesLogger(null);   // silent
//
// Errors are not logged here: they are thrown, as LakesError.

import type { LakesLogger } from '../interfaces/logger';

/** Writes to the console; it looks the console methods up on every call, so spies and mocks of console still see the messages. */
export class ConsoleLogger implements LakesLogger {
  /** console.log */
  info(message: string): void {
    console.log(message);
  }

  /** console.warn, with `detail` after the message when there is one */
  warn(message: string, detail?: unknown): void {
    if (detail === undefined) console.warn(message); else console.warn(message, detail);
  }

  /** console.error, with `detail` after the message when there is one */
  error(message: string, detail?: unknown): void {
    if (detail === undefined) console.error(message); else console.error(message, detail);
  }
}

/** Drops every message. */
export class SilentLogger implements LakesLogger {
  info(): void {}
  warn(): void {}
  error(): void {}
}

// the logger every message goes to: the console until setLakesLogger() is called
let current: LakesLogger = new ConsoleLogger();

/** Sends LakesORM's messages to `logger`; `null` silences them. */
export function setLakesLogger(logger: LakesLogger | null): void {
  current = logger ?? new SilentLogger();
}

/** The logger LakesORM writes to now. */
export function lakesLogger(): LakesLogger {
  return current;
}

// warnings given once per process, not once per row or per builder
const warned = new Set<string>();

/** Logs `message` as a warning the first time only. */
export function warnOnce(message: string): void {
  if (warned.has(message)) return;

  warned.add(message);
  current.warn(message);
}

/** Lets the warnings given once be given again; for tests. */
export function forgetWarnings(): void {
  warned.clear();
}
