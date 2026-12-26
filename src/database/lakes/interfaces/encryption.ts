export interface EncryptionResult {
  iv: string;
  encryptedData: string;
  mac: string;
  tag?: string;
}

/** The columns of a table stored encrypted, in snake_case. */
export interface EncryptedColumns {
  /** Values encrypted with a random IV: read back, never searched. */
  values: string[];
  /** Ids encrypted deterministically: equal ids give equal ciphertexts, so they can still be compared and joined. */
  ids: string[];
}

/** What a LakesHydrator reads of its table on every use: the encrypted columns, and the table's name. */
export interface TableSettings extends EncryptedColumns {
  /** The table's name (snake_case), so a column can be written with it in front: users.id. */
  table?: string;
  /** Columns (snake_case) left out of every row read back: the model's `hidden`, less what makeVisible() asked for. */
  hidden?: string[];
}
