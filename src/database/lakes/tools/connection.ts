// connection.ts
import { AsyncLocalStorage } from 'node:async_hooks';
import type { TransactionContext } from '../interfaces/transaction';

/**
 * The open transaction of the code running now (a DB.transaction() callback, or the code after
 * DB.beginTransaction()): every query made there, however deep, runs on its client instead of the pool.
 */
export const transactions = new AsyncLocalStorage<TransactionContext>();

/**
 * Set while a TransactionBuilder operation runs: only its c.query() reaches the transaction,
 * so every other query made there (models, execute(), DB.rawQuery(), DB.transaction()) is refused.
 */
export const transactionOperations = new AsyncLocalStorage<true>();
