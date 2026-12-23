// column-encryption.ts
import { CryptoAes256C } from './crypto';
import { ConfigurationError } from '../errors';

const MISSING_APP_KEY = "LakesORM: encrypted columns and ids need APP_KEY: add it to the project's .env "
  + "(APP_KEY=<32 random bytes, base64-encoded>, generate one with: openssl rand -base64 32)";

/** One cipher per key: deriving a key is slow, so it is done once per process. */
export class KeyRing {
  private readonly ciphers = new Map<string, CryptoAes256C>();

  /** The cipher of an APP_KEY value, derived once and kept. */
  cipherFor(appKey: string): CryptoAes256C {
    let cipher = this.ciphers.get(appKey);
    if (!cipher) {
      cipher = new CryptoAes256C(KeyRing.appKeyBytes(appKey));
      this.ciphers.set(appKey, cipher);
    }

    return cipher;
  }

  // APP_KEY: 32 random bytes, base64-encoded (openssl rand -base64 32), with or without a base64: prefix
  private static appKeyBytes(appKey: string): Buffer {
    const encoded = appKey.replace(/^base64:/, '');
    const bytes = Buffer.from(encoded, 'base64');

    // Buffer.from() skips characters that are not base64, so the encoding is checked by re-encoding
    if (bytes.length !== 32 || bytes.toString('base64') !== encoded) {
      throw new ConfigurationError("LakesORM: APP_KEY must be 32 random bytes, base64-encoded (openssl rand -base64 32)");
    }

    return bytes;
  }
}

/** The key ring every builder shares. */
export const keyRing = new KeyRing();

/**
 * Encrypts and decrypts column values and ids with APP_KEY, read from the environment on every use
 * (so a key set after the models were made is still used). APP_KEY is optional: a project without
 * encrypted columns or ids does not need it; encrypting or decrypting without it is a ConfigurationError.
 */
export class ColumnEncryption {
  constructor(private readonly keys: KeyRing = keyRing) {}

  /** The cipher of APP_KEY; without it, a ConfigurationError that says to set it. */
  cipher(): CryptoAes256C {
    const appKey = process.env.APP_KEY;
    if (!appKey) throw new ConfigurationError(MISSING_APP_KEY);

    return this.keys.cipherFor(appKey);
  }

  encrypt(value: string): string {
    if (value == null) return value;

    return this.cipher().encrypt(value);
  }

  decrypt(value: unknown): unknown {
    if (value == null || value === '') return value;

    return this.cipher().decrypt(value as string);
  }

  // equal ids give equal ciphertexts, so an encrypted id can still be compared and joined
  encryptId(value: unknown): unknown {
    return value == null ? value : this.cipher().encryptDeterministic(String(value));
  }

  // a ciphertext is always a string: anything else, such as the plain numeric id of a
  // joined table that took the id column's place in a SELECT *, is left as it is
  decryptId(value: unknown): unknown {
    return typeof value === 'string' ? this.cipher().decryptDeterministic(value) : value;
  }
}
