// eslint-disable-next-line no-restricted-imports
import { promises as fs } from "fs";
import path from "path";
import {
  CLAUDE_MD_END_MARKER,
  CLAUDE_MD_START_MARKER,
  claudeMdConvexSection,
} from "../../codegen_templates/claudemd.js";
import { CLAUDE_MD_AGENTS_IMPORT } from "../../codegen_templates/agentDocsPointer.js";
import {
  AGENTS_MD_END_MARKER,
  AGENTS_MD_START_MARKER,
} from "../../codegen_templates/agentsmd.js";
import { agentsMdPath, claudeMdPath } from "./paths.js";
import { type AiFilesState } from "./state.js";
import {
  type ManagedSectionTarget,
  type InjectResult,
  type StripResult,
  injectManagedSection,
  attemptToStripManagedSection,
  hasManagedSection,
  attemptToRemoveMarkdownSection,
  contentHasAgentDocsPointer,
  fileHasAgentDocsPointer,
  findMarkedSection,
  logUnbalancedMarkers,
  readFileOrNull,
  sameFile,
} from "./utils.js";
import { importsAgentsMd } from "./agentDocsPointer.js";
import { logMessage, logVerbose } from "../../../bundler/log.js";
import { chalkStderr } from "chalk";

function target(projectDir?: string): ManagedSectionTarget {
  return {
    filePath: claudeMdPath(projectDir),
    startMarker: CLAUDE_MD_START_MARKER,
    endMarker: CLAUDE_MD_END_MARKER,
  };
}

export async function injectClaudeMdSection({
  section,
  projectDir,
}: {
  section: string;
  projectDir?: string;
}): Promise<InjectResult> {
  return injectManagedSection({ ...target(projectDir), section });
}

export async function attemptToStripClaudeMdSection(
  projectDir: string,
): Promise<StripResult> {
  return attemptToStripManagedSection(target(projectDir));
}

export async function attemptToRemoveClaudeMdSection(
  projectDir: string,
): Promise<boolean> {
  return attemptToRemoveMarkdownSection({
    projectDir,
    strip: attemptToStripClaudeMdSection,
    fileName: "CLAUDE.md",
  });
}

export async function hasClaudeMdInstalled(
  projectDir: string,
): Promise<boolean> {
  return hasManagedSection(target(projectDir));
}

/**
 * Removes the Convex section from a CLAUDE.md that imports AGENTS.md, since
 * Claude Code reads AGENTS.md's copy and this one may still point at the
 * removed guidelines.md. Only when AGENTS.md has the section and the import
 * is outside the one being removed.
 */
async function dropSectionReadThroughImport(
  claudePath: string,
  claudeContent: string,
): Promise<boolean> {
  const found = findMarkedSection(
    claudeContent,
    CLAUDE_MD_START_MARKER,
    CLAUDE_MD_END_MARKER,
  );
  if (found.kind === "unbalanced")
    logUnbalancedMarkers("CLAUDE.md", CLAUDE_MD_START_MARKER);
  if (found.kind !== "found") return false;
  const agentsContent = await readFileOrNull(
    agentsMdPath(path.dirname(claudePath)),
  );
  if (
    agentsContent === null ||
    findMarkedSection(
      agentsContent,
      AGENTS_MD_START_MARKER,
      AGENTS_MD_END_MARKER,
    ).kind !== "found"
  )
    return false;
  const eol = claudeContent.includes("\r\n") ? "\r\n" : "\n";
  const rest =
    [
      claudeContent.slice(0, found.start).trimEnd(),
      // Whole blank lines only, so an indented code block after it keeps
      // its indent.
      claudeContent
        .slice(found.end)
        .replace(/^([ \t]*\r?\n)+/, "")
        .trimEnd(),
    ]
      .filter(Boolean)
      .join(eol + eol) + eol;
  if (!importsAgentsMd(rest)) return false;
  await fs.writeFile(claudePath, rest, "utf8");
  logMessage(
    `${chalkStderr.green("✔")} Removed the Convex section from CLAUDE.md: it imports AGENTS.md, which has it.`,
  );
  return true;
}

/**
 * Inject (or update) the Convex section in CLAUDE.md and record the hash.
 * Returns true if the file was actually written.
 *
 * Skipped while the project has the docs pointer block from `npx convex dev`,
 * which replaces this section: adding it back would give agents two blocks
 * that each say to read something first.
 */
export async function applyClaudeMdSection({
  projectDir,
  state,
}: {
  projectDir: string;
  state: AiFilesState;
}): Promise<boolean> {
  const claudePath = claudeMdPath(projectDir);
  const agentsPath = agentsMdPath(projectDir);

  if (await sameFile(claudePath, agentsPath)) {
    return false;
  }

  const claudeContent = await readFileOrNull(claudePath);
  if (contentHasAgentDocsPointer(claudeContent)) {
    logVerbose(
      `Left CLAUDE.md alone: it has the Convex docs pointer from \`npx convex dev\`.`,
    );
    return false;
  }

  if (claudeContent !== null && importsAgentsMd(claudeContent)) {
    if (await dropSectionReadThroughImport(claudePath, claudeContent)) {
      state.claudeMdHash = null;
      return true;
    }
    logVerbose(`Left CLAUDE.md alone: it imports AGENTS.md.`);
    return false;
  }

  if (claudeContent === null && (await fileHasAgentDocsPointer(agentsPath))) {
    await fs.writeFile(claudePath, CLAUDE_MD_AGENTS_IMPORT + "\n", "utf8");
    logMessage(`${chalkStderr.green("✔")} CLAUDE.md written`);
    return true;
  }

  const result = await injectClaudeMdSection({
    section: claudeMdConvexSection(),
    projectDir,
  });
  if (result.didWrite)
    logMessage(`${chalkStderr.green("✔")} CLAUDE.md written`);
  state.claudeMdHash = result.sectionHash;
  return result.didWrite;
}
