// lakes-crypto.ts
//
// Everything about encryption and APP_KEY:
// - LakesCrypto: the cipher (AES-256, encrypt-then-MAC; deterministic SIV for ids), one per APP_KEY
//   (LakesCrypto.forKey(), derived once per process), and the encryption of column values and ids
//   with the APP_KEY of .env (LakesCrypto.fromEnv(), encryptColumn(), decryptColumn(), encryptId(), decryptId());
// - one-way hashing, for passwords and other secrets that are checked, never read back:
//   LakesCrypto.hash() and LakesCrypto.checkHash() (Bun.password: argon2id by default, or bcrypt). They don't use APP_KEY.
// DatabaseKeyCtl (ctl/database-key.ts) makes an APP_KEY and writes it in .env.
import * as crypto from 'crypto';
import { ConfigurationError, LakesError } from "./lakes-error";
// only used when a value is encrypted: the import cycle (lakes-pool → hydrator → crypto) is never run at load time
import { LakesPool } from "../pools/lakes-pool";
import type { EncryptionResult, HashOptions } from '../interfaces/encryption';

// AES-256 (CBC with encrypt-then-MAC for values, CTR as SIV for ids)
export class LakesCrypto {

  // ---- APP_KEY and the column encryption: one cipher per key, shared by every builder ----

  private static readonly MISSING_APP_KEY = "LakesORM: encrypted columns and ids need APP_KEY: add it to the project's .env "
    + "(APP_KEY=<32 random bytes, base64-encoded>, generate one with: openssl rand -base64 32)";

  /** The cipher of each APP_KEY value used so far: deriving a key is slow, so it is done once per process. */
  private static readonly ciphers = new Map<string, LakesCrypto>();

  /** The cipher of an APP_KEY value, derived once and kept. */
  static forKey(appKey: string): LakesCrypto {
    let cipher = LakesCrypto.ciphers.get(appKey);
    if (!cipher) {
      cipher = new LakesCrypto(LakesCrypto.appKeyBytes(appKey));
      LakesCrypto.ciphers.set(appKey, cipher);
    }

    return cipher;
  }

  /**
   * The cipher of APP_KEY (`appKey` of database-config.ts, or APP_KEY of .env: LakesPool.appKey()),
   * read on every use (so a key set after the models were made is still used). APP_KEY is optional: a project without encrypted columns or ids does
   * not need it; without it, a ConfigurationError that says to set it.
   */
  static fromEnv(): LakesCrypto {
    const appKey = LakesPool.appKey();
    if (!appKey) throw new ConfigurationError(LakesCrypto.MISSING_APP_KEY);

    return LakesCrypto.forKey(appKey);
  }

  /** A column value, encrypted with APP_KEY (a random IV: read back, never searched). */
  static encryptColumn(value: string): string {
    if (value == null) return value;
    if (typeof value !== 'string') {
      throw new LakesError(`LakesORM: an encrypted column takes a string, not a ${(value as unknown) instanceof Date ? 'Date' : typeof value}: convert the value first (String(value), JSON.stringify(value))`);
    }

    return LakesCrypto.fromEnv().encrypt(value);
  }

  /** A column value read from the database, decrypted with APP_KEY. */
  static decryptColumn(value: unknown): unknown {
    if (value == null || value === '') return value;

    return LakesCrypto.fromEnv().decrypt(value as string);
  }

  /** An id, encrypted with APP_KEY: equal ids give equal ciphertexts, so it can still be compared and joined. */
  static encryptId(value: unknown): unknown {
    return value == null ? value : LakesCrypto.fromEnv().encryptDeterministic(String(value));
  }

  /**
   * An id read from the database, decrypted with APP_KEY. A ciphertext is always a string: anything else,
   * such as the plain numeric id of a joined table that took the id column's place in a SELECT *, is left as it is.
   */
  static decryptId(value: unknown): unknown {
    if (typeof value !== 'string' || LakesCrypto.PLAIN_UUID.test(value)) return value;

    return LakesCrypto.fromEnv().decryptDeterministic(value);
  }

  // ---- one-way hashing: passwords and other secrets that are checked, never read back ----

  /**
   * A one-way hash of a text, such as a password, to save in place of the text: argon2id by default (or bcrypt),
   * with a random salt, so hashing the same text twice gives two different hashes. Check a text against it with
   * checkHash(). It doesn't use APP_KEY: changing APP_KEY never breaks saved hashes.
   *
   *   const passwordHash = await LakesCrypto.hash(password);
   */
  static async hash(text: string, options: HashOptions = {}): Promise<string> {
    if (typeof text !== 'string') {
      throw new LakesError(`LakesCrypto.hash() takes a string, not ${text === null ? 'null' : `a ${typeof text}`}`);
    }
    if (text === '') throw new LakesError('LakesCrypto.hash() was given an empty text: check the value before hashing it');

    const { algorithm = 'argon2id', memoryCost, timeCost, cost } = options;
    const settings = algorithm === 'bcrypt'
      ? { algorithm, ...(cost === undefined ? {} : { cost }) }
      : { algorithm, ...(memoryCost === undefined ? {} : { memoryCost }), ...(timeCost === undefined ? {} : { timeCost }) };

    try {
      return await Bun.password.hash(text, settings as Parameters<typeof Bun.password.hash>[1]);
    } catch (error) {
      // a bad setting (bcrypt cost 40, memoryCost 1): the text itself is never put in the message
      throw new LakesError(`LakesCrypto.hash() could not hash with ${algorithm}: check the options (${(error as Error).message})`);
    }
  }

  /**
   * Whether a text matches a hash made by hash(), such as a password typed at login and the hash saved for it.
   * The comparison takes the same time whatever the text. An empty text, or no saved hash (null, undefined, ''),
   * is false; a saved value that is not a hash (plain text, a hash of another kind) is a LakesError.
   *
   *   if (!await LakesCrypto.checkHash(password, user.passwordHash)) throw new Error('wrong email or password');
   */
  static async checkHash(text: string, hash: string | null | undefined): Promise<boolean> {
    if (typeof text !== 'string' || text === '' || hash == null || hash === '') return false;
    if (typeof hash !== 'string') {
      throw new LakesError(`LakesCrypto.checkHash() takes the saved hash as a string, not a ${typeof hash}`);
    }

    try {
      return await Bun.password.verify(text, hash);
    } catch {
      throw new LakesError('LakesCrypto.checkHash() was given a saved value that is not a hash made by LakesCrypto.hash() '
        + '(argon2 or bcrypt): check that the column holds the hash, not the text itself');
    }
  }

  // an encrypted id is base64url, never a uuid: one comes from a joined table whose id is not encrypted
  private static readonly PLAIN_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

  // ---- one cipher: the key it was made with ----

  private readonly algorithm = 'aes-256-cbc';
  private readonly key: Buffer;
  // encrypt-then-MAC: a value is encrypted with one key and authenticated with another, both derived from the key above
  private readonly encryptionKey: Buffer;
  private readonly macKey: Buffer;
  // keys for deterministic (searchable) encryption, derived from the key above
  private readonly deterministicKey: Buffer;
  private readonly deterministicMacKey: Buffer;

  /**
   * @param secretKey The 32 bytes (256 bits) of the key: LakesCrypto.forKey() decodes them from APP_KEY.
   */
  constructor(secretKey: Buffer) {
    this.key = secretKey;

    if (!Buffer.isBuffer(this.key) || this.key.length !== 32) {
      throw new LakesError('the encryption key must be exactly 32 bytes (AES-256): check APP_KEY (openssl rand -base64 32)');
    }

    this.encryptionKey = Buffer.from(crypto.hkdfSync('sha256', this.key, Buffer.alloc(0), 'lakes-orm/randomized/key', 32));
    this.macKey = Buffer.from(crypto.hkdfSync('sha256', this.key, Buffer.alloc(0), 'lakes-orm/randomized/mac', 32));
    this.deterministicKey = Buffer.from(crypto.hkdfSync('sha256', this.key, Buffer.alloc(0), 'lakes-orm/deterministic/key', 32));
    this.deterministicMacKey = Buffer.from(crypto.hkdfSync('sha256', this.key, Buffer.alloc(0), 'lakes-orm/deterministic/mac', 32));
  }

  /**
   * encode the original string to base 64 string
   * @param originalString - The received plain text data.
   */
  protected base64Encode(originalString: string): string {
    // Convert originalString  to Base64 string
    return Buffer.from(originalString, 'utf-8').toString('base64')
  }

  /**
   * decode the  base 64 string to original string
   * @param base64String - The received plain text data.
   */
  protected base64Decode(base64String: string): string {
    // Convert the Base64 string back into a UTF-8 string
    return Buffer.from(base64String, 'base64').toString('utf-8');
  }


  /**
   * The MAC of a value: an HMAC-SHA256 of its IV and its ciphertext (encrypt-then-MAC),
   * so that a value is authenticated before it is decrypted.
   */
  protected ciphertextMAC(iv: Buffer, ciphertext: Buffer): Buffer {
    return crypto.createHmac('sha256', this.macKey).update(iv).update(ciphertext).digest();
  }


  /**
   * Encrypts plaintext data into hexadecimal format
   */
  public encrypt(plaintext: string): string {
    // Generate a fresh, random 16-byte Initialization Vector (IV) for every encryption
    const iv = crypto.randomBytes(16);
    
    const cipher = crypto.createCipheriv(this.algorithm, this.encryptionKey, iv);
    
    let encrypted = cipher.update(plaintext, 'utf8', 'hex');
    encrypted += cipher.final('hex');

    // generate a ma
    const encryptMac = this.ciphertextMAC(iv, Buffer.from(encrypted, 'hex')).toString('hex');


    const encryptedData : EncryptionResult = {
      iv: iv.toString('hex'),
      encryptedData: encrypted,
      mac: encryptMac
    };

    const jsonEcrypted: string = JSON.stringify(encryptedData);

    return this.base64Encode(jsonEcrypted);
  }

  /**
   * Decrypts a hexadecimal string back to plaintext
   */
  public decrypt(encrypted64: string): string {

    const encrypted = this.parseEncrypted(encrypted64);

    const encryptedData : string = encrypted.encryptedData;

    const ivHex = encrypted.iv;
    
    const iv = Buffer.from(ivHex, 'hex');
    const ciphertext = Buffer.from(encryptedData, 'hex');

    // verifiying the mac, before anything is decrypted
    const mac = Buffer.from(String(encrypted.mac), 'hex');
    const expectedMac = this.ciphertextMAC(iv, ciphertext);

    if (mac.length !== expectedMac.length || !crypto.timingSafeEqual(mac, expectedMac)) {
      throw new LakesError("an encrypted value could not be decrypted: MAC doesn't match the original value. It was encrypted with another APP_KEY, or changed in the database");
    }

    const decipher = crypto.createDecipheriv(this.algorithm, this.encryptionKey, iv);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  }

  /**
   * Reads the base64 JSON envelope ({ iv, encryptedData, mac }) of an encrypted value.
   * Plain text, or data encrypted by something else, gives a LakesError instead of a JSON SyntaxError.
   */
  private parseEncrypted(encrypted64: string): EncryptionResult {
    let encrypted: unknown;
    try {
      encrypted = JSON.parse(this.base64Decode(String(encrypted64)));
    } catch {
      encrypted = undefined;
    }

    const envelope = encrypted as Partial<EncryptionResult> | undefined;
    if (!envelope || typeof envelope !== 'object' || typeof envelope.iv !== 'string' || typeof envelope.encryptedData !== 'string') {
      throw new LakesError("this is not a valid encrypted value: the column holds plain data, or data encrypted by something else");
    }
    return envelope as EncryptionResult;
  }

  /**
   * Encrypts a value that must stay searchable (an id for example), as SIV with a MAC:
   * the MAC of the value is also the IV, so equal values always give equal ciphertexts
   * and can be compared, joined and indexed. Result: base64url(MAC + ciphertext).
   */
  public encryptDeterministic(plaintext: string): string {
    const data = Buffer.from(plaintext, 'utf8');
    const mac = this.deterministicMAC(data);

    const cipher = crypto.createCipheriv('aes-256-ctr', this.deterministicKey, mac);

    return Buffer.concat([mac, cipher.update(data), cipher.final()]).toString('base64url');
  }

  /**
   * Decrypts a value produced by encryptDeterministic, and returns it only if its MAC matches.
   * CTR has no padding, so decrypting before the check reveals nothing.
   */
  public decryptDeterministic(encrypted: string): string {
    const data = Buffer.from(String(encrypted), 'base64url');

    // 16 bytes of MAC come before the ciphertext
    if (data.length < 16) {
      throw new LakesError("this is not a valid encrypted value: the column holds plain data, or data encrypted by something else");
    }

    const mac = data.subarray(0, 16);
    const decipher = crypto.createDecipheriv('aes-256-ctr', this.deterministicKey, mac);
    const decrypted = Buffer.concat([decipher.update(data.subarray(16)), decipher.final()]);

    if (!crypto.timingSafeEqual(mac, this.deterministicMAC(decrypted))) {
      throw new LakesError("an encrypted id could not be decrypted: MAC doesn't match the original value. It was encrypted with another APP_KEY, or changed in the database");
    }

    return decrypted.toString('utf8');
  }

  // HMAC-SHA256 of the value, cut to 16 bytes: the IV of AES-256-CTR and the tag that authenticates the value
  private deterministicMAC(data: Buffer): Buffer {
    return crypto.createHmac('sha256', this.deterministicMacKey).update(data).digest().subarray(0, 16);
  }


}
