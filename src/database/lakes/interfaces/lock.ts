// lock.ts: the row locks of a SELECT (lockForUpdate(), sharedLock())

/** update: FOR UPDATE, no other transaction changes or locks the rows; share: FOR SHARE, others read and share-lock them, nobody changes them. */
export type LockMode = 'update' | 'share';

/** The options of lockForUpdate() and sharedLock(). */
export interface LockOptions {
  /** NOWAIT: fail at once (a QueryError) when another transaction holds one of the rows, instead of waiting. */
  noWait?: boolean;
  /** SKIP LOCKED: leave out the rows another transaction holds (a job queue: each worker takes rows no one else has). */
  skipLocked?: boolean;
  /** OF: the tables whose rows are locked, by SQL name. With joins, only the query's own table unless given. */
  of?: string[];
}

/**
 * The options of lockForUpdate() and sharedLock() on selectWithQuery() / with(): the parent rows are locked; `related`
 * locks the related rows too, each relation in its own query (with the same noWait / skipLocked).
 */
export interface RelationLockOptions {
  noWait?: boolean;
  skipLocked?: boolean;
  /** Lock the rows of the relations too, not only the parents. */
  related?: boolean;
}

/** The lock a SELECT takes, as the dialect writes it: the tables of OF already checked. */
export interface RowLock {
  mode: LockMode;
  noWait: boolean;
  skipLocked: boolean;
  of: string[];
}
