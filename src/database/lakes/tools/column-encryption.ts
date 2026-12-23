// column-encryption.ts
import { CryptoAes256C } from './crypto';
import { ConfigurationError } from '../errors';
import { lakesLogger } from '../logger';

/**
 * The key older versions used when APP_KEY was not set. It is public (it ships with LakesORM), so it
 * protects nothing; nothing is encrypted with it any more. It is kept only so that values written
 * with it stay readable: they are encrypted with APP_KEY the next time they are written.
 */
const LEGACY_KEY = "base64:P1G6tpneoQAlRZbZgdZ4on/8zMM+33JAtFT9VJn1Qc=";

const MISSING_APP_KEY = "LakesORM: APP_KEY is not set. Add it to the project's .env: "
  + "APP_KEY=<32 random bytes, base64-encoded> (generate one with: openssl rand -base64 32)";

/** One cipher per key: deriving a key is slow, so it is done once per process. */
export class KeyRing {
  private readonly ciphers = new Map<string, CryptoAes256C>();
  // warnings about the keys are given once per process, not once per row
  private readonly warned = new Set<string>();

  warnOnce(message: string): void {
    if (this.warned.has(message)) return;

    this.warned.add(message);
    lakesLogger().warn(message);
  }

  /** The cipher of an APP_KEY value. */
  cipherFor(appKey: string): CryptoAes256C {
    return this.cached(appKey, () => new CryptoAes256C(KeyRing.appKeyBytes(appKey)));
  }

  /** The cipher of the key older versions used without APP_KEY: only to read what they wrote. */
  legacyCipher(): CryptoAes256C {
    // the legacy key keeps its original derivation
    return this.cached(LEGACY_KEY, () => new CryptoAes256C(LEGACY_KEY));
  }

  private cached(key: string, make: () => CryptoAes256C): CryptoAes256C {
    let cipher = this.ciphers.get(key);
    if (!cipher) {
      cipher = make();
      this.ciphers.set(key, cipher);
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
 * (so a key set after the models were made is still used).
 */
export class ColumnEncryption {
  constructor(private readonly keys: KeyRing = keyRing) {}

  /** The cipher of APP_KEY, which must be set in .env: a ConfigurationError says so when it is not. */
  cipher(): CryptoAes256C {
    const appKey = process.env.APP_KEY;
    if (!appKey) throw new ConfigurationError(MISSING_APP_KEY);

    return this.keys.cipherFor(appKey);
  }

  encrypt(value: string): string {
    if (value == null) return value;

    return this.cipher().encrypt(value);
  }

  // a value written by an older version without APP_KEY is encrypted with the legacy key:
  // it is still read, and is encrypted with APP_KEY the next time it is written
  decrypt(value: unknown): unknown {
    if (value == null || value === '') return value;

    const cipher = this.cipher();
    try {
      return cipher.decrypt(value as string);
    } catch (error) {
      let plain: string;
      try {
        plain = this.keys.legacyCipher().decrypt(value as string);
      } catch {
        throw error;
      }

      this.keys.warnOnce("LakesORM: a value encrypted with the old built-in key was read; it is encrypted with APP_KEY when it is written again");
      return plain;
    }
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
