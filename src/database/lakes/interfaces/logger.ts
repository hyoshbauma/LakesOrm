/** What LakesORM writes its messages to. */
export interface LakesLogger {
  info(message: string): void;
  warn(message: string, detail?: unknown): void;
  error(message: string, detail?: unknown): void;
}
