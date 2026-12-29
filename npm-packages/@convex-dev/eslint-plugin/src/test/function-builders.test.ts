import parser from "@typescript-eslint/parser";
import { RuleTester } from "@typescript-eslint/rule-tester";
import type { RuleModule } from "@typescript-eslint/utils/ts-eslint";
import { Linter } from "@typescript-eslint/utils/ts-eslint";
import { describe, expect, it } from "vitest";
import { noOldRegisteredFunctionSyntax } from "../lib/no-old-registered-function-syntax.js";
import { noTimeOrRandomInQueries } from "../lib/no-time-or-random-in-queries.js";
import { requireAccessControl } from "../lib/require-access-control.js";
import { requireArgsValidator } from "../lib/require-args-validator.js";

const ruleTester = new RuleTester();
const filename = "convex/example.ts";

const settings = {
  convex: {
    functionBuilders: {
      authedQuery: "query",
      authedMutation: { kind: "mutation" },
      checkedQuery: { kind: "query", checksAccess: true },
      internalAuthedQuery: "internalQuery",
    },
  },
};

ruleTester.run("require-access-control", requireAccessControl, {
  valid: [
    {
      name: "Undeclared builder",
      code: `export const f = authedQuery({ handler: async () => 1 });`,
      filename,
    },
    {
      name: "Builder with an access control check in the handler",
      code: `export const f = authedQuery({ handler: async (ctx) => { await requireUser(ctx); } });`,
      filename,
      settings,
    },
    {
      name: "Builder that checks access itself",
      code: `export const f = checkedQuery({ handler: async () => 1 });`,
      filename,
      settings,
    },
    {
      name: "Internal builder",
      code: `export const f = internalAuthedQuery({ handler: async () => 1 });`,
      filename,
      settings,
    },
    {
      name: "Internal registrar imported under a public name",
      code: `
        import { internalQuery as query } from "./_generated/server";
        export const f = query({ handler: async () => 1 });
      `,
      filename,
    },
    {
      name: "Alias of an import from another module",
      code: `
        import { query as rawQuery } from "./database";
        export const f = rawQuery({ handler: async () => 1 });
      `,
      filename,
    },
    {
      name: "Names inherited from Object.prototype aren’t builders",
      code: `export const f = toString({ handler: async () => 1 });`,
      filename,
      settings,
    },
  ],
  invalid: [
    {
      name: "Builders",
      code: `
        export const f = authedQuery({ handler: async () => 1 });
        export const g = authedMutation({ handler: async () => 1 });
        export default authedQuery({ handler: async () => 1 });
      `,
      filename,
      settings,
      errors: [
        { messageId: "missing-access-control", line: 2 },
        { messageId: "missing-access-control", line: 3 },
        { messageId: "missing-access-control", line: 4 },
      ],
    },
    {
      name: "Aliased imports",
      code: `
        import { query as rawQuery } from "../_generated/server.js";
        export const f = rawQuery({ handler: async () => 1 });
      `,
      filename: "convex/nested/example.ts",
      errors: [{ messageId: "missing-access-control", line: 3 }],
    },
    {
      name: "Aliased import with a quoted name",
      code: `
        import { "query" as rawQuery } from "./_generated/server";
        export const f = rawQuery({ handler: async () => 1 });
      `,
      filename,
      errors: [{ messageId: "missing-access-control", line: 3 }],
    },
    {
      name: "The generated `query` doesn’t inherit checksAccess from a builder with the same name",
      code: `
        import { query } from "./_generated/server";
        export const f = query({ handler: async () => 1 });
      `,
      filename,
      settings: {
        convex: {
          functionBuilders: { query: { kind: "query", checksAccess: true } },
        },
      },
      errors: [{ messageId: "missing-access-control" }],
    },
  ],
});

ruleTester.run("require-args-validator", requireArgsValidator, {
  valid: [
    {
      name: "Undeclared builder",
      code: `export const f = authedQuery({ handler: async () => 1 });`,
      filename,
    },
    {
      name: "Builder with args",
      code: `export const f = authedQuery({ args: {}, handler: async () => 1 });`,
      filename,
      settings,
    },
  ],
  invalid: [
    {
      name: "Builders, including the ones that check access",
      code: `
        export const f = checkedQuery({ handler: async (ctx, { id }) => id });
        export const g = internalAuthedQuery({ handler: async (ctx, { id }) => id });
      `,
      filename,
      settings,
      errors: [{ messageId: "missing-args" }, { messageId: "missing-args" }],
    },
    {
      name: "Aliased imports",
      code: `
        import { internalAction as rawAction } from "./_generated/server";
        export const f = rawAction({ handler: async (ctx, { id }) => id });
      `,
      filename,
      errors: [{ messageId: "missing-args" }],
    },
  ],
});

ruleTester.run("no-time-or-random-in-queries", noTimeOrRandomInQueries, {
  valid: [
    {
      name: "Undeclared builder",
      code: `export const f = authedQuery({ handler: async () => Date.now() });`,
      filename,
    },
    {
      name: "Mutation builder and aliased mutation",
      code: `
        import { mutation as rawMutation } from "./_generated/server";
        export const f = authedMutation({ handler: async () => Date.now() });
        export const g = rawMutation({ handler: async () => Date.now() });
      `,
      filename,
      settings,
    },
  ],
  invalid: [
    {
      name: "Builders",
      code: `
        export const f = authedQuery({ handler: async () => Date.now() });
        export const g = internalAuthedQuery({ handler: async () => Math.random() });
      `,
      filename,
      settings,
      errors: [
        { messageId: "time-in-query" },
        { messageId: "random-in-query" },
      ],
    },
    {
      name: "Aliased imports",
      code: `
        import { query as rawQuery } from "./_generated/server";
        export const f = rawQuery({ handler: async () => Date.now() });
      `,
      filename,
      errors: [{ messageId: "time-in-query" }],
    },
  ],
});

ruleTester.run(
  "no-old-registered-function-syntax",
  noOldRegisteredFunctionSyntax,
  {
    valid: [
      {
        name: "Undeclared builder",
        code: `export const f = authedQuery(async (ctx) => 1);`,
        filename,
      },
    ],
    invalid: [
      {
        name: "Builders",
        code: `export const f = authedQuery(async (ctx) => 1);`,
        output: `export const f = authedQuery({
  args: {},
  handler: async (ctx) => 1
});`,
        filename,
        settings,
        errors: [{ messageId: "use-object-syntax" }],
      },
      {
        name: "Aliased imports",
        code: `import { action as rawAction } from "./_generated/server";
export const f = rawAction(async (ctx, args) => 1);`,
        output: `import { action as rawAction } from "./_generated/server";
export const f = rawAction({
  handler: async (ctx, args) => 1
});`,
        filename,
        errors: [{ messageId: "use-object-syntax" }],
      },
    ],
  },
);

describe("invalid settings", () => {
  const lint = (convex: unknown) =>
    new Linter().verify(
      "",
      [
        {
          files: ["**/*.ts"],
          languageOptions: { parser },
          plugins: {
            convex: {
              rules: {
                "require-args-validator": requireArgsValidator as RuleModule<
                  string,
                  unknown[]
                >,
              },
            },
          },
          rules: { "convex/require-args-validator": "error" },
          settings: { convex },
        },
      ],
      filename,
    );

  it.each([
    ["not an object", "settings.convex`"],
    [{ functionBuilders: ["authedQuery"] }, "expected an object"],
    [{ functionBuilders: { authedQuery: "querry" } }, "authedQuery"],
    [{ functionBuilders: { authedQuery: { checksAccess: true } } }, "kind"],
    [
      { functionBuilders: { authedQuery: { kind: "query", checksAccess: 1 } } },
      "checksAccess",
    ],
  ])("rejects %j", (convex, message) => {
    expect(() => lint(convex)).toThrow(message);
  });

  it("ignores unrelated settings", () => {
    expect(lint({ other: true })).toEqual([]);
  });
});
