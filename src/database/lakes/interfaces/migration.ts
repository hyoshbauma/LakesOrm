
// migration.ts: the shapes the migration runner (ctl/migration.ts) works with
import type { LakesResult } from './driver';

/** What a migration's up() and down() are given by the runner. */
export interface MigrationContext {
  /** Runs SQL on the migration's connection. */
  query: (sql: string, params?: unknown[]) => Promise<LakesResult>;
  /** Writes a message through the LakesORM logger. */
  log: (message: string) => void;
}

/** A migration file as the runner loaded it. */
export interface Migration {
  /** The file name, without .ts: the key it is recorded under. */
  name: string;
  /** When it was made (the file's leading digits): migrations run in this order. */
  timestamp: number;
  /** Makes the change. */
  up: (ctx: MigrationContext) => Promise<void>;
  /** Undoes the change. */
  down: (ctx: MigrationContext) => Promise<void>;
}

/** A row of the migrations table: a migration that ran. */
export interface MigrationRecord {
  id: number;
  /** The migration's name. */
  name: string;
  /** The migration's timestamp. */
  timestamp: number;
  /** When it ran. */
  executed_at: Date;
  /** The hash of its source when it ran. */
  checksum: string;
}

/** What happened to one migration in a run of up() or down(). */
export interface MigrationResult {
  /** The migration's name. */
  name: string;
  /** Whether it ran, failed, or was not run. */
  status: 'success' | 'failed' | 'skipped';
  /** How long it took, in milliseconds. */
  duration: number;
  /** The error message, when it failed. */
  error?: string;
}

