import { describe, expect, test } from "vitest";
import {
  CORE_API_RULES,
  KEY_DOCS_GROUPS,
  MAX_ENTRY_COMBINED_BYTES,
  MAX_FIRST_PAGE_TOKENS,
  assertDocsBudgets,
  buildGroupedIndex,
  buildKeyDocsSection,
  compactMarkdownTables,
  isExcludedTopDir,
  trimDuplicateComponentUrls,
} from "./docs-slim.mjs";

describe("docs-slim helpers", () => {
  test("excludes non-code top-level folders while keeping code and auth docs", () => {
    for (const excluded of [
      "dashboard/deployments/logs.mdx",
      "team-management/custom-roles.mdx",
      "ai/using-claude-code.mdx",
      "tutorial/index.mdx",
      "chef/index.mdx",
    ]) {
      expect(isExcludedTopDir(excluded)).toBe(true);
    }
    for (const kept of [
      "database/schemas.mdx",
      "auth/convex-auth/getting-started.mdx",
      "convex-auth-api/server/index.md",
      "functions/http-actions.mdx",
      "what-to-use-when.md",
    ]) {
      expect(isExcludedTopDir(kept)).toBe(false);
    }
  });

  test("compacts Prettier markdown table padding outside fenced code blocks", () => {
    const input = [
      "| Col A         | Col B                  |",
      "| ------------- | ---------------------- |",
      "| `UNIQUE`      | Check index in mut.    |",
      "```md",
      "| Keep          | Spaces in code         |",
      "```",
    ].join("\n");
    const out = compactMarkdownTables(input);
    expect(out).toBe(
      [
        "| Col A | Col B |",
        "| --- | --- |",
        "| `UNIQUE` | Check index in mut. |",
        "```md",
        "| Keep          | Spaces in code         |",
        "```",
      ].join("\n"),
    );
  });

  test("trims duplicate component directory URLs only when a local README path follows", () => {
    const withReadme =
      "- **Who's online** → [`@convex-dev/presence`](https://www.convex.dev/components/presence), README at `node_modules/@convex-dev/presence/README.md`.";
    expect(trimDuplicateComponentUrls(withReadme)).toBe(
      "- **Who's online** → `@convex-dev/presence` (`node_modules/@convex-dev/presence/README.md`).",
    );

    const withoutReadme =
      "**SMS** → [`@convex-dev/twilio`](https://www.convex.dev/components/twilio).";
    expect(trimDuplicateComponentUrls(withoutReadme)).toBe(withoutReadme);
  });

  test("validates Key docs entries against the bundle and fails on missing paths", () => {
    const allKeyPaths = KEY_DOCS_GROUPS.flatMap(([, paths]) => paths);
    const completeMap = new Map(allKeyPaths.map((p) => [p, p]));
    const section = buildKeyDocsSection(completeMap, "index.md");
    expect(section).toContain("## Key docs in this folder");
    expect(section).toContain("[index.md](./index.md)");

    const incompleteMap = new Map(completeMap);
    incompleteMap.delete("functions/http-actions.mdx");
    expect(() => buildKeyDocsSection(incompleteMap, "index.md")).toThrow(
      /Key docs entry missing from bundle: functions\/http-actions\.mdx/,
    );
  });

  test("builds grouped index omitting partials and convex-auth-api entries with pointer note", () => {
    const pages = [
      { relative: "recipes/what-to-use-when.mdx", out: "what-to-use-when.md" },
      {
        relative: "auth/convex-auth/index.mdx",
        out: "auth/convex-auth/index.mdx",
      },
      {
        relative: "convex-auth-api/server/index.md",
        out: "convex-auth-api/server/index.md",
      },
      { relative: "database/_partial.mdx", out: "database/_partial.mdx" },
      { relative: "database/schemas.mdx", out: "database/schemas.mdx" },
    ];
    const index = buildGroupedIndex({
      pages,
      firstPage: "what-to-use-when.md",
      indexPage: "index.md",
      titleOf: (p) => p.out,
      hasConvexAuthApiOnDisk: true,
    });
    expect(index).toContain(
      "Read [what-to-use-when.md](what-to-use-when.md) first.",
    );
    expect(index).toContain("## auth/");
    expect(index).toContain("bundled under `convex-auth-api/`");
    expect(index).not.toContain("convex-auth-api/server/index.md");
    expect(index).not.toContain("_partial.mdx");
    expect(index).toContain("- database/schemas.mdx: `schemas.mdx`");
  });

  test("enforces first-page token cap and combined entry byte cap", () => {
    expect(() =>
      assertDocsBudgets({
        firstPageContent: "# ok\n" + CORE_API_RULES,
        indexContent: "# Convex docs\n",
      }),
    ).not.toThrow();

    expect(() =>
      assertDocsBudgets({
        firstPageContent: "x".repeat(MAX_FIRST_PAGE_TOKENS * 4 + 4),
        indexContent: "# ok\n",
      }),
    ).toThrow(/what-to-use-when\.md is ~/);

    expect(() =>
      assertDocsBudgets({
        firstPageContent: "x".repeat(16_000),
        indexContent: "y".repeat(MAX_ENTRY_COMBINED_BYTES - 15_999),
      }),
    ).toThrow(/what-to-use-when\.md \+ index\.md is/);
  });

  test("core rules accurately allow components.* and frame explicit table names as preferred", () => {
    expect(CORE_API_RULES).toContain("Prefer explicit table names");
    expect(CORE_API_RULES).not.toMatch(/\bdeprecated\b/i);
    expect(CORE_API_RULES).toContain(
      "use `components.*` when calling mounted Convex components",
    );
  });
});
