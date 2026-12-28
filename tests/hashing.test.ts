import { expect, test } from "bun:test";
import { LakesCrypto } from "../src/database/lakes/tools/lakes-crypto";
import { LakesError } from "../src/database/lakes/tools/lakes-error";

// low costs: the tests check behaviour, not strength
const FAST_ARGON = { memoryCost: 1024, timeCost: 1 } as const;
const FAST_BCRYPT = { algorithm: "bcrypt", cost: 4 } as const;

test("hash() makes an argon2id hash by default, salted: two hashes of one text differ", async () => {
  const first = await LakesCrypto.hash("s3cret pass", FAST_ARGON);
  const second = await LakesCrypto.hash("s3cret pass", FAST_ARGON);

  expect(first.startsWith("$argon2id$")).toBe(true);
  expect(first).not.toBe(second);
  expect(first).not.toContain("s3cret");
});

test("hash() keeps the settings in the hash", async () => {
  expect(await LakesCrypto.hash("pw", FAST_ARGON)).toContain("m=1024,t=1");
});

test("checkHash() is true for the text that was hashed, false for any other", async () => {
  const saved = await LakesCrypto.hash("correct horse", FAST_ARGON);

  expect(await LakesCrypto.checkHash("correct horse", saved)).toBe(true);
  expect(await LakesCrypto.checkHash("correct horsE", saved)).toBe(false);
  expect(await LakesCrypto.checkHash("correct horse ", saved)).toBe(false);
});

test("bcrypt hashes are made and checked too", async () => {
  const saved = await LakesCrypto.hash("pässwörd ✓", FAST_BCRYPT);

  expect(saved.startsWith("$2b$04$")).toBe(true);
  expect(await LakesCrypto.checkHash("pässwörd ✓", saved)).toBe(true);
  expect(await LakesCrypto.checkHash("passwort", saved)).toBe(false);
});

test("checkHash() is false with no saved hash or an empty text", async () => {
  const saved = await LakesCrypto.hash("pw", FAST_ARGON);

  expect(await LakesCrypto.checkHash("pw", null)).toBe(false);
  expect(await LakesCrypto.checkHash("pw", undefined)).toBe(false);
  expect(await LakesCrypto.checkHash("pw", "")).toBe(false);
  expect(await LakesCrypto.checkHash("", saved)).toBe(false);
});

test("checkHash() throws a LakesError when the saved value is not a hash", async () => {
  const error = await LakesCrypto.checkHash("pw", "pw").catch(e => e);

  expect(error).toBeInstanceOf(LakesError);
  expect(error.message).toContain("not a hash made by LakesCrypto.hash()");
});

test("hash() refuses an empty text or a value that is not a string, and never echoes the text", async () => {
  await expect(LakesCrypto.hash("")).rejects.toThrow("empty text");
  await expect(LakesCrypto.hash(null as unknown as string)).rejects.toThrow("takes a string, not null");
  await expect(LakesCrypto.hash(42 as unknown as string)).rejects.toThrow("not a number");

  const bad = await LakesCrypto.hash("top-secret", { algorithm: "bcrypt", cost: 40 }).catch(e => e);
  expect(bad).toBeInstanceOf(LakesError);
  expect(bad.message).toContain("check the options");
  expect(bad.message).not.toContain("top-secret");
});

test("hashing doesn't need APP_KEY", async () => {
  const saved = process.env.APP_KEY;
  delete process.env.APP_KEY;
  try {
    const hash = await LakesCrypto.hash("pw", FAST_ARGON);
    expect(await LakesCrypto.checkHash("pw", hash)).toBe(true);
  } finally {
    if (saved !== undefined) process.env.APP_KEY = saved;
  }
});
