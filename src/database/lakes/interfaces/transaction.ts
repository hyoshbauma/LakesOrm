import type { LakesTransactionClient } from './driver';

/** The open transaction of the code running now (DB.transaction() or DB.beginTransaction()): its client, while it is open. */
export interface TransactionContext {
  // the connection the transaction runs on, out of the pool until it ends
  client: LakesTransactionClient;
  // false once COMMIT or ROLLBACK ran
  open: boolean;
  // savepoints made so far (nested transactions, DB.savePoint()), to name the next one
  savepoints: number;
  // opened by DB.beginTransaction(): DB.commit() / DB.rollBack() end it, and queries go back to the pool after
  manual?: boolean;
  // savepoints of the nested DB.beginTransaction() calls still open, innermost last
  levels?: number[];
  // savepoints made by DB.savePoint(), that DB.rollBack(point) can return to
  points?: number[];
  // the nested DB.transaction() callbacks running now: how many DB.beginTransaction() levels were open when each started
  scopes?: number[];
}
