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
