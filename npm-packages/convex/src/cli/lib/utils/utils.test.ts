import { InvalidArgumentError } from "commander";
import { expect, test } from "vitest";
import { parsePositiveInteger } from "./utils.js";

test("parsePositiveInteger accepts only positive whole numbers", () => {
  expect(parsePositiveInteger("20000")).toBe(20_000);
  for (const value of ["0", "-1", "8191.5", "Infinity", "abc"]) {
    expect(() => parsePositiveInteger(value)).toThrow(InvalidArgumentError);
  }
});
