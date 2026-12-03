import { describe, expect, test } from "vitest";
import { parseLiteral } from "./docs-literal.mjs";

describe("parseLiteral", () => {
  test("reads the forms our <Snippet> attributes use", () => {
    expect(parseLiteral(`"\\nexport default http;"`)).toBe(
      "\nexport default http;",
    );
    expect(parseLiteral(`'{\\n\\t"functions": "src/convex/"\\n}'`)).toBe(
      '{\n\t"functions": "src/convex/"\n}',
    );
    expect(
      parseLiteral('`import { query } from "./_generated/server";\n`'),
    ).toBe('import { query } from "./_generated/server";\n');
    expect(parseLiteral("`    // do something with \\`user\\`...\n`")).toBe(
      "    // do something with `user`...\n",
    );
    expect(parseLiteral(`["generateUploadUrl\\\\(", "body:",\n]`)).toEqual([
      "generateUploadUrl\\(",
      "body:",
    ]);
    expect(parseLiteral(`[{ from: "beforeLoad", to: "^  \\\\}," }]`)).toEqual([
      { from: "beforeLoad", to: "^  \\}," },
    ]);
  });

  test("reads regex replacements, slashes and classes included", () => {
    const [[a, aWith], [b, bWith]] = parseLiteral(`[
      [/https?:\\/\\/localhost:8000/g, 'CONVEX_URL_GOES_HERE'],
      [/[/]_OMIT_[0-9]+/g, ""],
    ]`);
    expect(a).toEqual(/https?:\/\/localhost:8000/g);
    expect(aWith).toBe("CONVEX_URL_GOES_HERE");
    expect("x http://localhost:8000 y".replace(a, aWith)).toBe(
      "x CONVEX_URL_GOES_HERE y",
    );
    expect(b).toEqual(/[/]_OMIT_[0-9]+/g);
    expect(bWith).toBe("");
  });

  test.each([
    "(() => { globalThis.pwned = true; return [] })()",
    "[process.env.NPM_TOKEN]",
    "`${globalThis.pwned = true}`",
    '"a" + "b"',
    "[1]",
    "{ toString() { globalThis.pwned = true } }",
    '"unterminated',
    "[/x/g, ''] ; globalThis.pwned = true",
  ])("rejects %s without running it", (expression) => {
    expect(() => parseLiteral(expression)).toThrow(/not a literal/);
    expect(globalThis.pwned).toBeUndefined();
  });

  test("an object's __proto__ key is a plain key", () => {
    const parsed = parseLiteral(`{ __proto__: "x" }`);
    expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
    expect(Object.keys(parsed)).toEqual(["__proto__"]);
  });
});
