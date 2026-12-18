import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { expect, test } from "vitest";
import * as server from "../../server/index.js";
import { componentServerTS } from "./component_server.js";
import { serverCodegen } from "./server.js";

test.each([
  ["JavaScript", serverCodegen({ useTypeScript: false, envVars: [] }).JS],
  ["TypeScript", serverCodegen({ useTypeScript: true, envVars: [] }).TS],
  ["component TypeScript", componentServerTS(false, [])],
])(
  "generated %s env sees added, changed, and removed variables",
  (_, source) => {
    const process = {
      env: { REMOVED: "old", CHANGED: "first" } as Record<string, string>,
    };
    assert(source);
    const module: { exports: { env?: Record<string, string | undefined> } } = {
      exports: {},
    };
    const { code } = transformSync(source, { loader: "ts", format: "cjs" });
    runInNewContext(code, { module, process, require: () => server });
    const { env } = module.exports;
    assert(env);
    expect({ ...env }).toEqual({ REMOVED: "old", CHANGED: "first" });

    process.env = { ADDED: "new", CHANGED: "second" };

    expect(env.CHANGED).toBe("second");
    expect(env.ADDED).toBe("new");
    expect(env.REMOVED).toBeUndefined();
    expect("REMOVED" in env).toBe(false);
    expect({ ...env }).toEqual({ ADDED: "new", CHANGED: "second" });
  },
);
