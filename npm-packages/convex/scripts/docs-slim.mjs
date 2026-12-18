// Helpers for keeping the bundled agent docs compact, accurate, and within
// token budgets when `scripts/build-docs.mjs` builds `docs/` at pack time.
// Kept separate from `build-docs.mjs` so Vitest can test them without needing
// `dist/` built first (matching `docs-literal.mjs`).

// Non-code docs (web dashboard UI, billing/team management, editor setup,
// tutorials, Chef) are left out of the npm bundle so agents don't browse them;
// links to them rewrite to docs.convex.dev via `siteRouteByFile`.
export const UNBUNDLED_TOP_DIRS = new Set([
  "dashboard",
  "team-management",
  "ai",
  "tutorial",
  "chef",
]);

// Generated Convex Auth typedoc reference stays on disk for direct lookups,
// while its entries are omitted from `index.md` so the index stays compact.
export const INDEX_OMITTED_TOP_DIRS = new Set(["convex-auth-api"]);

// Budget caps enforced at pack time so the entry docs don't silently bloat
// back into a full manual or trip 30 KB CLI tool-output truncation.
export const MAX_CORE_RULES_TOKENS = 1000;
export const MAX_FIRST_PAGE_TOKENS = 5500;
export const MAX_ENTRY_COMBINED_BYTES = 28_000;

export function estimateTokens(text) {
  return Math.ceil(text.length / 4);
}

// Keep this strictly to universal, every-file Convex conventions (~10 bullets
// max). Subsystem details belong on their own doc page with a one-line link
// in `what-to-use-when.mdx` or `KEY_DOCS_GROUPS`.
export const CORE_API_RULES = `
## Core API & conventions (installed Convex version)

This section covers core Convex syntax and conventions. **Only open another guide in this folder when you need a specific feature or API not covered here** (such as auth, file storage, search, HTTP actions, \`commitTs\`, or components).

- **Prefer explicit table names on \`ctx.db\` (supported since 1.31+):** Pass the table name first in new code: \`ctx.db.get("tasks", id)\`, \`ctx.db.patch("tasks", id, { done: true })\`, \`ctx.db.replace("tasks", id, doc)\`, \`ctx.db.delete("tasks", id)\`, \`ctx.db.insert("tasks", doc)\`.
- **Functions & validators:** Use the object form from \`./_generated/server\` (\`query\`, \`mutation\`, \`action\`, \`internalQuery\`, \`internalMutation\`, \`internalAction\`). Always declare \`args\` using \`v\` from \`"convex/values"\` (\`v.string()\`, \`v.number()\`, \`v.boolean()\`, \`v.int64()\`, \`v.id("table")\`, \`v.null()\`, \`v.optional(...)\`, \`v.array(...)\`, \`v.object(...)\`, \`v.union(...)\`, \`v.literal(...)\`, \`v.record(...)\`, \`v.commitTs()\`). Avoid \`v.any()\`.
- **Schema & indexes (\`convex/schema.ts\`):** \`defineSchema({ tasks: defineTable({ ... }).index("by_status", ["status"]) })\`. Query with \`.withIndex("by_status", (q) => q.eq("status", "open"))\` (equality predicates first, range on the last field; \`_creationTime\` is auto-appended). Avoid \`.filter()\` on DB queries — use an index or filter small results in TypeScript.
- **Bounded reads & counts:** Use \`.take(n)\` or \`.paginate(paginationOpts)\` rather than unbounded \`.collect()\`. Never count with \`.collect().length\` or capped \`.take(n).length\`. Don't call \`Date.now()\` inside a query (update a flag via scheduler or pass a rounded arg from the client).
- **Pagination:** Import \`paginationOptsValidator\` from \`"convex/server"\`. Accept \`args: { paginationOpts: paginationOptsValidator, ... }\` and return \`await ctx.db.query("t").withIndex(...).order("desc").paginate(args.paginationOpts)\`. On React: \`const { results, status, loadMore } = usePaginatedQuery(api.mod.fn, { ... }, { initialNumItems: 20 });\`.
- **Internal functions, scheduling & actions:** For your own app functions, pass \`internal.*\` (not \`api.*\`) to \`ctx.scheduler.runAfter(delayMs, fn, args)\` / \`runAt\` and \`ctx.runQuery\` / \`ctx.runMutation\` / \`ctx.runAction\`; use \`components.*\` when calling mounted Convex components. Always \`await\` promises. Put \`"use node";\` in a dedicated file only for Node actions. Share query/mutation logic via plain TypeScript helpers rather than \`ctx.runQuery\`/\`ctx.runMutation\`, and avoid sequential \`runQuery\`/\`runMutation\` loops in actions.
- **Auth & typed env:** Derive the current user server-side from \`await ctx.auth.getUserIdentity()\`; never trust a client-supplied \`userId\`. Declare env vars in \`convex/convex.config.ts\` (\`defineApp({ env: { KEY: v.string() } })\`) and read them via \`import { env } from "./_generated/server"\` instead of \`process.env\`.
- **Sign-in:** In a new app, use Convex Auth (\`npm install @convex-dev/auth\`), including for passwords and for an HTTP API. Never write your own password hashing, session tokens or \`sessions\` table. Convex Auth needs no keys or secrets; follow \`auth/convex-auth/getting-started.mdx\`. If the app already has an auth provider, keep it.
- **Components:** \`npm install\` the package, read \`node_modules/@convex-dev/<name>/README.md\`, mount in \`convex/convex.config.ts\` (\`const app = defineApp(); app.use(comp); export default app;\`), and expose authorized wrapper functions in \`convex/\`.
- **React + Vite client:** \`const convex = new ConvexReactClient(import.meta.env.VITE_CONVEX_URL as string);\` wrap \`<App />\` in \`<ConvexProvider client={convex}>\`. Import \`useQuery\`, \`useMutation\`, \`useAction\`, \`usePaginatedQuery\` from \`"convex/react"\`, \`api\` from \`"../convex/_generated/api"\`, and \`Id\`, \`Doc\` from \`"../convex/_generated/dataModel"\`.
`;

export const KEY_DOCS_GROUPS = [
  [
    "Database",
    [
      "database/schemas.mdx",
      "database/writing-data.mdx",
      "database/reading-data/reading-data.mdx",
      "database/reading-data/indexes/indexes.mdx",
      "database/pagination.mdx",
      "database/advanced/commit-timestamp.mdx",
      "database/advanced/occ.mdx",
      "recipes/porting-from-sql.mdx",
    ],
  ],
  [
    "Functions & scheduling",
    [
      "functions/query-functions.mdx",
      "functions/mutation-functions.mdx",
      "functions/actions.mdx",
      "functions/http-actions.mdx",
      "functions/validation.mdx",
      "functions/error-handling/application-errors.mdx",
      "scheduling/scheduled-functions.mdx",
      "scheduling/cron-jobs.mdx",
    ],
  ],
  [
    "Auth, search, files & AI",
    [
      "auth/convex-auth/getting-started.mdx",
      "auth/convex-auth/methods/username-password.mdx",
      "auth/convex-auth/methods/username-passkey.mdx",
      "search/text-search.mdx",
      "search/vector-search.mdx",
      "file-storage/overview.mdx",
      "file-storage/upload-files.mdx",
      "file-storage/file-metadata.mdx",
      "ai-gateway/overview.mdx",
    ],
  ],
  [
    "Client, components & limits",
    [
      "quickstart/react.mdx",
      "client/react/overview.mdx",
      "client/react/optimistic-updates.mdx",
      "components/using.mdx",
      "components/authoring.mdx",
      "config/convex-config.mdx",
      "production/environment-variables.mdx",
      "production/state/limits.mdx",
      "understanding/best-practices/best-practices.mdx",
      "testing/convex-test.mdx",
    ],
  ],
];

export function isExcludedTopDir(relative) {
  const top = relative.includes("/") ? relative.split("/", 1)[0] : "";
  return UNBUNDLED_TOP_DIRS.has(top);
}

/**
 * Removes Prettier's column-alignment padding from markdown tables while
 * leaving fenced code blocks untouched.
 */
export function compactMarkdownTables(body) {
  let fence = null;
  return body
    .split("\n")
    .map((line) => {
      const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
      if (marker !== undefined) {
        if (fence === null) fence = marker;
        else if (marker[0] === fence[0] && marker.length >= fence.length) {
          fence = null;
        }
        return line;
      }
      if (fence !== null || !line.startsWith("|")) return line;
      if (/^\|[\s-:|]+\|$/.test(line)) {
        return line.replace(/-{4,}/g, "---").replace(/ {2,}/g, " ");
      }
      return line.replace(/ {2,}(?=\|)/g, " ");
    })
    .join("\n");
}

/**
 * Drops redundant `https://www.convex.dev/components/...` links where the
 * local `node_modules/@convex-dev/.../README.md` path is already listed.
 */
export function trimDuplicateComponentUrls(body) {
  return body.replace(
    /\[(`@convex-dev\/[^`]+`)\]\(https:\/\/www\.convex\.dev\/components\/[^)]+\),\s*README\s+at\s+(`node_modules\/@convex-dev\/[^`]+\/README\.md`)/g,
    "$1 ($2)",
  );
}

export function buildKeyDocsSection(outByFile, indexPage) {
  const lines = [
    "## Key docs in this folder",
    "",
    "Open only the specific guide you need (paths relative to `node_modules/convex/docs/`):",
  ];
  for (const [label, paths] of KEY_DOCS_GROUPS) {
    for (const p of paths) {
      if (!outByFile.has(p)) {
        throw new Error(`build-docs: Key docs entry missing from bundle: ${p}`);
      }
    }
    lines.push(`- **${label}:** ${paths.map((p) => `\`${p}\``).join(", ")}`);
  }
  lines.push(
    "",
    `For other auth providers, frameworks, or self-hosting, see [${indexPage}](./${indexPage}).`,
  );
  return lines.join("\n") + "\n";
}

export function buildGroupedIndex({
  pages,
  firstPage,
  indexPage,
  titleOf,
  hasConvexAuthApiOnDisk,
}) {
  const groups = new Map();
  for (const page of pages) {
    const base = page.relative.slice(page.relative.lastIndexOf("/") + 1);
    if (
      base.startsWith("_") ||
      page.out === firstPage ||
      page.out === indexPage
    ) {
      continue;
    }
    const slash = page.out.indexOf("/");
    const top = slash === -1 ? "." : page.out.slice(0, slash);
    if (INDEX_OMITTED_TOP_DIRS.has(top)) continue;
    const rest = slash === -1 ? page.out : page.out.slice(slash + 1);
    if (!groups.has(top)) groups.set(top, []);
    groups.get(top).push({ rest, title: titleOf(page) });
  }
  const lines = [
    "# Convex docs",
    "",
    `Read [${firstPage}](${firstPage}) first. Pages below are grouped by folder (\`<folder>/<path>\`).`,
    "",
  ];
  for (const grp of [...groups.keys()].sort()) {
    lines.push(grp === "." ? "## Root" : `## ${grp}/`);
    if (grp === "auth" && hasConvexAuthApiOnDisk) {
      lines.push(
        "- Generated Convex Auth API reference files are also bundled under `convex-auth-api/`.",
      );
    }
    const items = groups.get(grp).sort((a, b) => a.rest.localeCompare(b.rest));
    for (const item of items) {
      lines.push(`- ${item.title}: \`${item.rest}\``);
    }
    lines.push("");
  }
  return lines.join("\n").trimEnd() + "\n";
}

export function assertDocsBudgets({ firstPageContent, indexContent }) {
  const coreTokens = estimateTokens(CORE_API_RULES);
  if (coreTokens > MAX_CORE_RULES_TOKENS) {
    throw new Error(
      `build-docs: CORE_API_RULES is ~${coreTokens} tokens (cap ${MAX_CORE_RULES_TOKENS}). Keep it to universal every-file rules.`,
    );
  }
  const firstTokens = estimateTokens(firstPageContent);
  if (firstTokens > MAX_FIRST_PAGE_TOKENS) {
    throw new Error(
      `build-docs: what-to-use-when.md is ~${firstTokens} tokens (cap ${MAX_FIRST_PAGE_TOKENS}). Move detailed patterns to linked pages.`,
    );
  }
  const combinedBytes =
    Buffer.byteLength(firstPageContent, "utf8") +
    Buffer.byteLength(indexContent, "utf8");
  if (combinedBytes > MAX_ENTRY_COMBINED_BYTES) {
    throw new Error(
      `build-docs: what-to-use-when.md + index.md is ${combinedBytes} bytes (cap ${MAX_ENTRY_COMBINED_BYTES}).`,
    );
  }
}
