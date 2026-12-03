import { determineAgent } from "@vercel/detect-agent";

/**
 * Returns the name of the AI agent running this process, or null if none is
 * detected. `@vercel/detect-agent` recognizes the environment variables that
 * agents like Claude Code, Codex and Cursor set; `CONVEX_AGENT_MODE` is
 * Convex's own.
 */
export async function detectAiAgent(): Promise<string | null> {
  if (process.env.CONVEX_AGENT_MODE) {
    return "CONVEX_AGENT_MODE";
  }
  const result = await determineAgent();
  return result.isAgent ? result.agent.name : null;
}

/**
 * Agent names `@vercel/detect-agent` reports from a variable the editor also
 * sets in a person's own terminal, mapped to that variable. Fine for
 * telemetry, but not enough to write files for. Cursor's own agent sets
 * `CURSOR_AGENT` and is reported as `cursor-cli` instead.
 */
const EDITOR_TERMINAL_VARS = new Map([
  ["cursor", "CURSOR_TRACE_ID"],
  ["replit", "REPL_ID"],
]);

/**
 * `detectAiAgent` without the editor terminal signals above. detect-agent
 * checks `CURSOR_TRACE_ID` before most agents, so Claude Code running in
 * Cursor's terminal comes back as `cursor`; this asks again with those
 * variables hidden. `AI_AGENT` is an explicit claim and is trusted as is.
 */
export async function detectAiAgentForWritingFiles(): Promise<string | null> {
  const name = await detectAiAgent();
  if (name === null || !EDITOR_TERMINAL_VARS.has(name)) return name;
  if (process.env.AI_AGENT?.trim()) return name;

  const hidden = new Map<string, string | undefined>();
  for (const variable of EDITOR_TERMINAL_VARS.values()) {
    hidden.set(variable, process.env[variable]);
    delete process.env[variable];
  }
  // determineAgent reads every variable before its first await, so putting
  // them back right after the call can't race with other code.
  let retry: ReturnType<typeof determineAgent>;
  try {
    retry = determineAgent();
  } finally {
    for (const [variable, value] of hidden) {
      if (value !== undefined) process.env[variable] = value;
    }
  }
  const result = await retry;
  return result.isAgent && !EDITOR_TERMINAL_VARS.has(result.agent.name)
    ? result.agent.name
    : null;
}
