export const AGENTS_MD_START_MARKER = "<!-- convex-ai-start -->";
export const AGENTS_MD_END_MARKER = "<!-- convex-ai-end -->";

/**
 * The AI files section's text, for a project whose convex package ships no
 * docs (see `installAiFiles`).
 */
export function convexAiMarkdownBody(): string {
  return `This project uses [Convex](https://convex.dev) as its backend.

Convex may differ from your training data: APIs, conventions and
recommended components may all have changed. Before writing any Convex code,
read the relevant guide at https://docs.convex.dev.

Convex agent skills for common tasks can be installed by running
\`npx convex ai-files install\`.`;
}

/**
 * Returns the Convex section to inject into AGENTS.md.
 * The section is delimited by markers so it can be identified and updated
 * without clobbering any user-written content in the file.
 */
export function agentsMdConvexSection(): string {
  return `${AGENTS_MD_START_MARKER}

${convexAiMarkdownBody()}

${AGENTS_MD_END_MARKER}`;
}
