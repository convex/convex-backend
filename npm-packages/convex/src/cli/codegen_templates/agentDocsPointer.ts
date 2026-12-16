export const AGENT_DOCS_START_MARKER = "<!-- BEGIN:convex-agent-rules -->";
export const AGENT_DOCS_END_MARKER = "<!-- END:convex-agent-rules -->";

/**
 * The page the block tells agents to read first, at the top of the convex
 * package's `docs/` folder. Everything that names it reads it from here:
 * `scripts/build-docs.mjs` (from the built package) writes it from the docs
 * page of the same name, and the publishing test checks a packed release has
 * it.
 */
export const AGENT_DOCS_FIRST_PAGE = "what-to-use-when.md";

/** Lists every page in the bundle by title, written by `build-docs.mjs`. */
export const AGENT_DOCS_INDEX_PAGE = "index.md";

export const AGENT_DOCS_AUTH_PAGE = "auth.md";

function agentDocsBlockBody(docsDir: string): string {
  return `## This is NOT the Convex you know

<!-- prettier-ignore -->
This version of Convex may differ from your training data: APIs, conventions and
recommended components may all have changed. Before writing any Convex code,
read \`${docsDir}${AGENT_DOCS_FIRST_PAGE}\` first, then the relevant
guide in \`${docsDir}\`. They match the installed version.

<!-- prettier-ignore -->
If your user has no Convex account, \`npx convex dev\` runs a backend on this
machine only. To put the app online without an account, follow
\`${docsDir}${AGENT_DOCS_AUTH_PAGE}\`.`;
}

/**
 * The block `npx convex dev` keeps in AGENTS.md when a coding agent runs
 * it (`deploy` only prints a hint). It points at the docs shipped in the convex
 * npm package, so it stays the same across releases while the docs it points
 * at track the installed version.
 *
 * The first paragraph is the wording that matched or beat the AI files
 * guidelines on every task in our agent evals; change it only with a new eval.
 * The opt-out is an HTML comment so it stays out of that paragraph and out of
 * the rendered file. Prettier leaves the paragraphs with paths alone so hoisted
 * package paths of different lengths keep the same wrapping.
 *
 * `docsDir` is the path to the package's `docs/` folder relative to the
 * project directory, with a trailing slash.
 */
export function agentDocsPointerBlock(docsDir: string): string {
  return `${AGENT_DOCS_START_MARKER}

${agentDocsBlockBody(docsDir)}

\`npx convex dev\` adds this block back if it's removed, so commit it with your
work.

<!-- To turn this off, run npx convex ai-files disable. -->
${AGENT_DOCS_END_MARKER}`;
}

/**
 * The package-level `AGENTS.md` shipped at `node_modules/convex/AGENTS.md`
 * alongside `docs/` (matching `node_modules/next/AGENTS.md`), using relative
 * paths so coding agents that inspect `node_modules/convex/` discover the
 * bundled docs directly.
 */
export function packageAgentsMdBlock(): string {
  return `${AGENT_DOCS_START_MARKER}

${agentDocsBlockBody("docs/")}

${AGENT_DOCS_END_MARKER}
`;
}

/** What `npx convex dev` puts in a new CLAUDE.md, so Claude Code reads AGENTS.md. */
export const CLAUDE_MD_AGENTS_IMPORT = "@AGENTS.md";
