// Reads the JavaScript literals our docs pass to `<Snippet>` attributes
// (`replacements={[[/_OMIT_[0-9]+/g, ""]]}`, `prefix={`...`}` and so on) for
// `build-docs.mjs`, without running them. The docs source is edited more
// freely than the package's code, and the pack that reads it can publish, so
// an attribute must never be able to run code there.
//
// Takes strings ('', "", and template literals without `${}`), regex
// literals, and arrays and plain objects of those (nested, with trailing
// commas). Anything else throws, and `build-docs.mjs` leaves that tag as it
// was.

const ESCAPES = {
  n: "\n",
  t: "\t",
  r: "\r",
  b: "\b",
  f: "\f",
  v: "\v",
  0: "\0",
};

export function parseLiteral(source) {
  let i = 0;

  const fail = (what) => {
    throw new Error(`not a literal: ${what} at ${i} in ${source.slice(0, 80)}`);
  };

  const skipSpace = () => {
    for (;;) {
      while (i < source.length && /\s/.test(source[i])) i++;
      if (source.startsWith("//", i)) {
        const end = source.indexOf("\n", i);
        i = end === -1 ? source.length : end + 1;
      } else if (source.startsWith("/*", i)) {
        const end = source.indexOf("*/", i + 2);
        if (end === -1) fail("unterminated comment");
        i = end + 2;
      } else {
        return;
      }
    }
  };

  const string = (quote) => {
    i++;
    let out = "";
    while (i < source.length && source[i] !== quote) {
      const c = source[i];
      if (quote === "`" && c === "$" && source[i + 1] === "{")
        fail("template expression");
      if (quote !== "`" && c === "\n") fail("newline in string");
      if (c !== "\\") {
        out += c;
        i++;
        continue;
      }
      const next = source[i + 1];
      if (next === undefined) fail("unterminated escape");
      if (next === "\n") {
        i += 2;
      } else if (next === "u" || next === "x") {
        const braced = next === "u" && source[i + 2] === "{";
        const hex = braced
          ? /^\{([0-9a-fA-F]+)\}/.exec(source.slice(i + 2))
          : new RegExp(`^[0-9a-fA-F]{${next === "u" ? 4 : 2}}`).exec(
              source.slice(i + 2),
            );
        if (!hex) fail("bad escape");
        out += String.fromCodePoint(parseInt(braced ? hex[1] : hex[0], 16));
        i += 2 + hex[0].length;
      } else {
        out += ESCAPES[next] ?? next;
        i += 2;
      }
    }
    if (source[i] !== quote) fail("unterminated string");
    i++;
    return out;
  };

  const regex = () => {
    const start = i;
    i++;
    let inClass = false;
    while (i < source.length) {
      const c = source[i];
      if (c === "\n") fail("newline in regex");
      if (c === "\\") i += 2;
      else {
        if (c === "[") inClass = true;
        else if (c === "]") inClass = false;
        else if (c === "/" && !inClass) break;
        i++;
      }
    }
    if (source[i] !== "/") fail("unterminated regex");
    const body = source.slice(start + 1, i);
    i++;
    const flags = /^[dgimsuvy]*/.exec(source.slice(i))[0];
    i += flags.length;
    return new RegExp(body, flags);
  };

  const array = () => {
    i++;
    const items = [];
    for (;;) {
      skipSpace();
      if (source[i] === "]") {
        i++;
        return items;
      }
      items.push(value());
      skipSpace();
      if (source[i] === ",") i++;
      else if (source[i] !== "]") fail("expected , or ]");
    }
  };

  const object = () => {
    i++;
    const out = {};
    for (;;) {
      skipSpace();
      if (source[i] === "}") {
        i++;
        return out;
      }
      const c = source[i];
      let key;
      if (c === '"' || c === "'") key = string(c);
      else {
        const name = /^[A-Za-z_$][\w$]*/.exec(source.slice(i));
        if (!name) fail("bad key");
        key = name[0];
        i += key.length;
      }
      skipSpace();
      if (source[i] !== ":") fail("expected :");
      i++;
      Object.defineProperty(out, key, {
        value: value(),
        enumerable: true,
        writable: true,
        configurable: true,
      });
      skipSpace();
      if (source[i] === ",") i++;
      else if (source[i] !== "}") fail("expected , or }");
    }
  };

  const value = () => {
    skipSpace();
    const c = source[i];
    if (c === '"' || c === "'" || c === "`") return string(c);
    if (c === "/") return regex();
    if (c === "[") return array();
    if (c === "{") return object();
    return fail("unsupported expression");
  };

  const result = value();
  skipSpace();
  if (i !== source.length) fail("trailing text");
  return result;
}
