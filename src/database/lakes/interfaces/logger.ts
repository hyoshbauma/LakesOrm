/** What LakesORM writes its messages to. */
export interface LakesLogger {
  /** A progress or result message (the CLI, migrations, tx.build()). */
  info(message: string): void;
  /** Something that works but needs a look; `detail` is extra data, such as the error that caused it. */
  warn(message: string, detail?: unknown): void;
  /** A failure; `detail` is extra data, such as the error. */
  error(message: string, detail?: unknown): void;
}
