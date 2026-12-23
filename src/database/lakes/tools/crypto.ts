import * as crypto from 'crypto';
import { LakesOrmError } from "../errors";

interface EncryptionResult {
  iv: string;
  encryptedData: string;
  mac: string;
  tag?: string;
}

// OpenSslAes256Cbc
export class CryptoAes256C {

  private readonly algorithm = 'aes-256-cbc';
  private readonly key: Buffer;
  // encrypt-then-MAC: a value is encrypted with one key and authenticated with another, both derived from the key above
  private readonly encryptionKey: Buffer;
  private readonly macKey: Buffer;
  // keys for deterministic (searchable) encryption, derived from the key above
  private readonly deterministicKey: Buffer;
  private readonly deterministicMacKey: Buffer;

  /**
   * @param secretKey Must be exactly 32 bytes (256 bits)
   */
  constructor(secretKey: string | Buffer) {


    if (typeof secretKey === 'string') {
      // Ensure the key length matches requirements

      secretKey = this.base64Decode(secretKey);
      this.key = crypto.scryptSync(secretKey, 'salt', 32);

    } else {
      this.key = secretKey;
    }

    if (this.key.length !== 32) {
      throw new LakesOrmError('the encryption key must be exactly 32 bytes (AES-256): check APP_KEY (openssl rand -base64 32)');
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
   * Generates a Hash-based Message Authentication Code (HMAC) using SHA-256.
   * Only values written before encrypt-then-MAC carry this MAC, of the plaintext: decryptLegacy() checks it.
   * @param message - The plain text data to authenticate.
   * @param secretKey - The shared secret key known only to sender and receiver.
   * @returns The hex-encoded MAC string.
   */
  protected generateMAC(message: string, ivHex : string ): string {
    return crypto.createHmac('sha256', this.key.toString('hex'))
      .update(message+ivHex)
      .digest('hex');
  }

  /**
   * Safely verifies if a provided MAC matches the expected MAC for a given message.
   * Uses timingSafeEqual to protect against timing attacks.
   * @param message - The received plain text data.
   * @param secretKey - The shared secret key.
   * @param receivedMac - The MAC tag provided with the message.
   */
  protected verifyMAC(message: string, ivHex : string , receivedMac: string): boolean {
    //
    const expectedMac = this.generateMAC(message, ivHex);
    
    // Convert strings to Buffers for secure timing-safe comparison
    const expectedBuffer = Buffer.from(expectedMac, 'hex');
    const receivedBuffer = Buffer.from(receivedMac, 'hex');

    // Verify buffers match and have identical lengths
    if (expectedBuffer.length !== receivedBuffer.length) {
      return false;
    }
    
    return crypto.timingSafeEqual(expectedBuffer, receivedBuffer);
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
      return this.decryptLegacy(encrypted);
    }

    const decipher = crypto.createDecipheriv(this.algorithm, this.encryptionKey, iv);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  }

  /**
   * Reads the base64 JSON envelope ({ iv, encryptedData, mac }) of an encrypted value.
   * Plain text, or data encrypted by something else, gives a LakesOrmError instead of a JSON SyntaxError.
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
      throw new LakesOrmError("this is not a valid encrypted value: the column holds plain data, or data encrypted by something else");
    }
    return envelope as EncryptionResult;
  }

  /**
   * Decrypts a value written before encrypt-then-MAC: it was encrypted with the key itself, and its MAC covers the plaintext.
   * That MAC can only be checked after decrypting, so every failure gives the same error:
   * a bad padding must not be told apart from a bad MAC.
   */
  private decryptLegacy(encrypted: EncryptionResult): string {
    try {
      const decipher = crypto.createDecipheriv(this.algorithm, this.key, Buffer.from(encrypted.iv, 'hex'));

      let decrypted = decipher.update(encrypted.encryptedData, 'hex', 'utf8');
      decrypted += decipher.final('utf8');

      if (this.verifyMAC(decrypted, encrypted.iv, encrypted.mac)) {
        return decrypted;
      }
    } catch {
      // reported below, as a MAC that does not match
    }

    throw new LakesOrmError("an encrypted value could not be decrypted: MAC doesn't match the original value. It was encrypted with another APP_KEY, or changed in the database");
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
      throw new LakesOrmError("this is not a valid encrypted value: the column holds plain data, or data encrypted by something else");
    }

    const mac = data.subarray(0, 16);
    const decipher = crypto.createDecipheriv('aes-256-ctr', this.deterministicKey, mac);
    const decrypted = Buffer.concat([decipher.update(data.subarray(16)), decipher.final()]);

    if (!crypto.timingSafeEqual(mac, this.deterministicMAC(decrypted))) {
      throw new LakesOrmError("an encrypted id could not be decrypted: MAC doesn't match the original value. It was encrypted with another APP_KEY, or changed in the database");
    }

    return decrypted.toString('utf8');
  }

  // HMAC-SHA256 of the value, cut to 16 bytes: the IV of AES-256-CTR and the tag that authenticates the value
  private deterministicMAC(data: Buffer): Buffer {
    return crypto.createHmac('sha256', this.deterministicMacKey).update(data).digest().subarray(0, 16);
  }


}
