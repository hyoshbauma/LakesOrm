import { afterEach, expect, spyOn, test } from "bun:test";
import { uuidv4, uuidv7, uuidv7Date } from "../src/database/lakes/tools/uuid";
import { ToolLakesService } from "../src/database/lakes/tools/tools.service";

const v4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const v7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

afterEach(() => {
  // a mocked clock must not leak into the next test
  (Date.now as unknown as { mockRestore?: () => void }).mockRestore?.();
});

test("uuidv4() is a random version 4 UUID", () => {
  const ids = Array.from({ length: 1000 }, () => uuidv4());
  for (const id of ids) expect(id).toMatch(v4);
  expect(new Set(ids).size).toBe(1000);
});

test("uuidv7() is a version 7 UUID that carries its creation time", () => {
  const before = Date.now();
  const id = uuidv7();
  const after = Date.now();

  expect(id).toMatch(v7);
  const created = uuidv7Date(id).getTime();
  expect(created).toBeGreaterThanOrEqual(before);
  expect(created).toBeLessThanOrEqual(after);
});

// uuidv7() never goes back in time, so the mocked clocks below are later than
// the real one and increase from test to test
test("uuidv7() writes the millisecond timestamp in the first 48 bits", () => {
  const ms = Date.UTC(2030, 5, 1, 10, 0, 0, 123);
  spyOn(Date, "now").mockReturnValue(ms);
  const id = uuidv7();

  const hex = ms.toString(16).padStart(12, "0");
  expect(id.slice(0, 13)).toBe(`${hex.slice(0, 8)}-${hex.slice(8)}`);
  expect(uuidv7Date(id).toISOString()).toBe("2030-06-01T10:00:00.123Z");
});

test("uuidv7() ids sort in creation order, also within one millisecond", () => {
  spyOn(Date, "now").mockReturnValue(Date.UTC(2031, 0, 1));
  const sameMs = Array.from({ length: 3000 }, () => uuidv7());

  // more than 2048 ids in one millisecond: still unique and increasing
  expect(new Set(sameMs).size).toBe(3000);
  expect([...sameMs].sort()).toEqual(sameMs);
  for (const id of sameMs) expect(id).toMatch(v7);
});

test("uuidv7() never goes back when the clock does", () => {
  const now = spyOn(Date, "now");
  now.mockReturnValue(Date.UTC(2032, 0, 1, 0, 0, 1));
  const later = uuidv7();
  now.mockReturnValue(Date.UTC(2032, 0, 1, 0, 0, 0));   // the clock moved back one second
  const next = uuidv7();

  expect(next > later).toBe(true);
  expect(uuidv7Date(next).getTime()).toBe(Date.UTC(2032, 0, 1, 0, 0, 1));
});

test("uuidv7Date() refuses anything but a UUIDv7", () => {
  expect(() => uuidv7Date(uuidv4())).toThrow("is not a UUIDv7");
  expect(() => uuidv7Date("not-a-uuid")).toThrow("is not a UUIDv7");
});

test("ToolLakesService has uuidv4() and uuidv7()", () => {
  const tools = new ToolLakesService();
  expect(tools.uuidv4()).toMatch(v4);
  expect(tools.uuidv7()).toMatch(v7);
});
