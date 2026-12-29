/**
 * How LakesCrypto.hash() hashes a text (Bun.password). Every field is optional: the default is argon2id
 * with Bun's settings (64 MiB, 2 passes). The settings are kept in the hash, so checkHash() needs none.
 */
export interface HashOptions {
  /** argon2id (default; recommended), argon2i, argon2d, or bcrypt. */
  algorithm?: 'argon2id' | 'argon2i' | 'argon2d' | 'bcrypt';
  /** argon2 only: memory used, in KiB (default 65536, 64 MiB). */
  memoryCost?: number;
  /** argon2 only: number of passes (default 2). */
  timeCost?: number;
  /** bcrypt only: cost, 4 to 31 (default 10). */
  cost?: number;
}

/** An encrypted value before it is base64-encoded: what LakesCrypto stores in an encrypted column. */
export interface EncryptionResult {
  /** The random initialisation vector, in hex. */
  iv: string;
  /** The ciphertext, in hex. */
  encryptedData: string;
  /** The HMAC of the IV and the ciphertext, in hex: a changed value fails to decrypt. */
  mac: string;
  /** The authentication tag of an AEAD cipher, when the cipher makes one. */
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
