// seed.ts: the shapes the seed runner (ctl/seed.ts) works with
import type { LakesResult } from './driver';

/** What a seed's run() is given by the runner. */
export interface SeedContext {
  /** Runs SQL on the seed's connection, inside its transaction: values go in `params`. */
  query: (sql: string, params?: unknown[]) => Promise<LakesResult>;
  /** Writes a message through the LakesORM logger, prefixed with the seed's name. */
  log: (message: string) => void;
}

/** What `insertInChunks()` inserts into: a model, or `DB.table()`. */
export interface SeedTarget<R> {
  insert(rows: R[]): Promise<unknown>;
}

/** A seed file as the runner loaded it. */
export interface Seed {
  /** The seed's name (its `name`, else the file name without extension): the key it is recorded under. */
  name: string;
  /** When it was made (its `timestamp`, else the file's leading digits): seeds run in this order. */
  timestamp: number;
  /** The file it was loaded from. */
  file: string;
  /** Writes the seed's rows. */
  run: (ctx: SeedContext) => Promise<void>;
  /** Whether it runs where LAKES_ENV=production. */
  production: boolean;
}

/** A row of the seeds table: a seed that ran. */
export interface SeedRecord {
  id: number;
  /** The seed's name. */
  name: string;
  /** The seed's timestamp. */
  timestamp: number;
  /** When it last ran. */
  executed_at: Date | string;
  /** The hash of its run() when it last ran. */
  checksum: string;
}

/** Which seeds a run of `SeedCtl.run()` takes. */
export interface SeedRunOptions {
  /** Only the seed with this name (or file name, with or without its extension). */
  only?: string;
  /** Run seeds again even when they have already run. */
  again?: boolean;
}

/** What happened to one seed in a run. */
export interface SeedResult {
  /** The seed's name. */
  name: string;
  /** success: it ran; skipped: not run (see `reason`); failed: it was rolled back. */
  status: 'success' | 'failed' | 'skipped';
  /** Why a seed was skipped: it had already run, or it isn't for production (LAKES_ENV=production). */
  reason?: 'already run' | 'not for production';
  /** How long it took, in milliseconds. */
  duration: number;
  /** The error message, when it failed. */
  error?: string;
}

/** Where each seed stands, from `SeedCtl.status()`. */
export interface SeedStatus {
  /** Not run yet, in the order they would run. */
  pending: string[];
  /** Already run. */
  executed: string[];
  /** Run, but their run() changed since. */
  changed: string[];
  /** Recorded as run, but their file is gone. */
  missing: string[];
}

/** A file of the seed folder, as `SeedTemplate.files()` lists it. */
export interface SeedFile {
  /** The file name, with its extension. */
  file: string;
  /** Its absolute path. */
  path: string;
  /** The leading time of its name (2026_12_31_101500), or '' when it has none. */
  timestamp: string;
  /** The name after the time (roles). */
  name: string;
}

/** What `lakes seed -e` exports. */
export interface SeedExportOptions {
  /** The tables (SQL names or table keys: order_items, orderItem); every table of the database when left out. */
  tables?: string[];
  /** At most this many rows per table (the first by their first column). */
  limit?: number;
}

/** One table of `lakes seed -e`, in the order the seeds run (a table after those its foreign keys point at). */
export interface SeedExport {
  /** The SQL table. */
  table: string;
  /** The seed written (`<table>-data`), or undefined when the table had no row. */
  seed?: string;
  /** The seed's file name. */
  file?: string;
  /** How many rows it holds. */
  rows: number;
}
