import { expect, test } from "vitest";
import { compareValues } from "../src/values/index.js";

const bytes = (...values) => Uint8Array.from(values).buffer;

test("bytes compare in unsigned lexicographic order", () => {
  const ordered = [
    bytes(),
    bytes(0),
    bytes(0, 255),
    bytes(1),
    bytes(127),
    bytes(128),
    bytes(128, 0),
    bytes(255),
  ];
  for (const [i, a] of ordered.entries()) {
    for (const [j, b] of ordered.entries()) {
      expect(compareValues(a, b.slice(0))).toBe(Math.sign(i - j));
    }
  }
});

test("every byte can decide the order of nested binary keys", () => {
  const a = new Uint8Array(513).fill(128);
  for (let i = 0; i < a.length; i++) {
    const b = a.slice();
    b[i] = 127;
    // Later bytes must never outweigh the first differing byte.
    b.fill(255, i + 1);
    expect(compareValues([1, { key: a.buffer }], [1, { key: b.buffer }])).toBe(
      1,
    );
    expect(compareValues(b.buffer, a.buffer)).toBe(-1);
  }
});

test("bytes keep their type order between strings and arrays", () => {
  expect(compareValues("", bytes())).toBe(-1);
  expect(compareValues(bytes(), [])).toBe(-1);
  expect(compareValues([], bytes())).toBe(1);
  expect(compareValues(bytes(), "")).toBe(1);
});
