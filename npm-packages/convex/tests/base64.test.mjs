import { expect, test } from "vitest";
import { Base64 } from "../src/values/index.js";

test("encodes only the selected bytes with the standard alphabet and padding", () => {
  const bytes = Uint8Array.of(0, 251, 255, 255, 0);
  expect(Base64.fromByteArray(bytes.subarray(1, 1))).toBe("");
  expect(Base64.fromByteArray(bytes.subarray(1, 2))).toBe("+w==");
  expect(Base64.fromByteArray(bytes.subarray(1, 3))).toBe("+/8=");
  expect(Base64.fromByteArray(bytes.subarray(1, 4))).toBe("+///");
  expect(Base64.fromByteArrayUrlSafeNoPadding(bytes.subarray(1, 3))).toBe(
    "-_8",
  );
  const long = new Uint8Array(12).fill(255);
  long[0] = long[11] = 0;
  expect(Base64.fromByteArray(long.subarray(1, 9))).toBe("//////////8=");
  expect(Base64.fromByteArray(long.subarray(1, 10))).toBe("////////////");
  expect(Base64.fromByteArray(long.subarray(1, 11))).toBe("/////////////w==");
});

test("encodes a detached view as an empty string", () => {
  const bytes = Uint8Array.of(251);
  globalThis.structuredClone(bytes.buffer, { transfer: [bytes.buffer] });
  expect(Base64.fromByteArray(bytes)).toBe("");
});

test("preserves array-like inputs accepted by the portable encoder", () => {
  const bytes = new Uint8Array(8).fill(255);
  const proxy = new Proxy(bytes, {
    get: (target, key) => Reflect.get(target, key, target),
  });
  for (const input of [
    Array.from(bytes),
    new Uint8ClampedArray(bytes),
    proxy,
  ]) {
    expect(Base64.fromByteArray(input)).toBe("//////////8=");
  }
});
