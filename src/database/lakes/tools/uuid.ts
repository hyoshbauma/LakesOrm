import { getRandomValues, randomUUID } from "node:crypto";
import { LakesError } from "./lakes-error";

/**
 * A random UUID, version 4 (RFC 9562): 122 random bits.
 *
 *   uuidv4()   // '3b241101-e2bb-4255-8caf-4136c566a962'
 */
export function uuidv4(): string {
  return randomUUID();
}

// the last timestamp and counter used: ids made in the same millisecond take the next counter
let lastMs = -1;
let counter = 0;

/**
 * A time-ordered UUID, version 7 (RFC 9562): the first 48 bits are the Unix time
 * in milliseconds, so ids sort by creation time, as strings and as PostgreSQL
 * `UUID` values. That keeps a primary key index compact, unlike random v4 ids.
 *
 * Within one process the ids also keep their order inside a millisecond: the next
 * 12 bits are a counter, started at a random value below 2048 each millisecond.
 * If the clock goes back, the last timestamp is kept, so no id sorts before an
 * earlier one. The remaining 62 bits are random.
 *
 *   uuidv7()   // '019b4a8f-2c1e-7a3b-9f04-5d6e7a8b9c0d'
 */
export function uuidv7(): string {
  // bytes 0-1 of `random` seed the counter, bytes 2-9 fill the random part
  const now = Date.now();
  const random = new Uint8Array(10);
  getRandomValues(random);

  if (now > lastMs) {
    lastMs = now;
    // a random start below 2048 leaves room for 2048 more ids in this millisecond
    counter = ((random[0]! << 8) | random[1]!) & 0x7ff;
  } else if (counter < 0xfff) {
    counter++;
  } else {
    // 4096 ids in one millisecond: borrow the next one
    lastMs++;
    counter = ((random[0]! << 8) | random[1]!) & 0x7ff;
  }

  const bytes = new Uint8Array(16);
  // 48-bit big-endian Unix milliseconds
  let ms = lastMs;
  for (let i = 5; i >= 0; i--) {
    bytes[i] = ms % 256;
    ms = Math.floor(ms / 256);
  }
  bytes[6] = 0x70 | (counter >> 8);           // version 7, then the counter's high 4 bits
  bytes[7] = counter & 0xff;
  bytes.set(random.subarray(2), 8);           // 64 random bits...
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;       // ...of which the first 2 are the RFC variant (10)

  // 8-4-4-4-12 hex digits
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The creation time written in a UUIDv7: `uuidv7Date(id)` gives a Date. A text that is not a UUIDv7 throws a LakesError. */
export function uuidv7Date(id: string): Date {
  // 32 hex digits, and the version digit (the 13th) is 7
  const hex = id.replace(/-/g, "");
  if (!/^[0-9a-f]{32}$/i.test(hex) || hex[12] !== "7") {
    throw new LakesError(`LakesORM: ${id} is not a UUIDv7`);
  }
  return new Date(parseInt(hex.slice(0, 12), 16));
}
