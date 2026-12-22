import path from "path";
import { chalkStderr } from "chalk";
import { logMessage } from "../../../bundler/log.js";
import {
  AGENTS_MD_START_MARKER,
  AGENTS_MD_END_MARKER,
} from "../../codegen_templates/agentsmd.js";
import {
  CLAUDE_MD_START_MARKER,
  CLAUDE_MD_END_MARKER,
} from "../../codegen_templates/claudemd.js";
import {
  AGENT_DOCS_START_MARKER,
  AGENT_DOCS_END_MARKER,
} from "../../codegen_templates/agentDocsPointer.js";
import { hashSha256 } from "../utils/hash.js";
import {
  type AiFilesPaths,
  agentsMdPath,
  claudeMdPath,
  guidelinesPathForConvexDir,
} from "./paths.js";
import { type AiFilesState, attemptReadAiState } from "./state.js";
import { type AiFilesProjectConfig } from "../config.js";
import { isAiFilesDisabled } from "./index.js";
import { findMarkedSection, readFileOrNull } from "./utils.js";
import { findInstalledDocsDir, importsAgentsMd } from "./agentDocsPointer.js";
import { hasPreviouslyInstalledSkills } from "./skills.js";

// AI files no longer writes guidelines.md (agents read the docs in the
// convex package), so it's only mentioned when an old copy is still there.
function logGuidelinesStatus({
  guidelinesFile,
  guidelinesRelPath,
  state,
  mentioned,
}: {
  guidelinesFile: string | null;
  guidelinesRelPath: string;
  state: AiFilesState | null;
  /** AGENTS.md or CLAUDE.md mentions a guidelines.md, so update keeps it. */
  mentioned: boolean;
}): void {
  if (guidelinesFile === null) return;
  const ours =
    state !== null &&
    state.guidelinesHash !== null &&
    hashSha256(guidelinesFile) === state.guidelinesHash;
  logMessage(
    ours && !mentioned
      ? `  ${chalkStderr.yellow("⚠")} ${guidelinesRelPath}: no longer used — run ${chalkStderr.bold("npx convex ai-files update")} to remove it`
      : ours
        ? `  ${chalkStderr.yellow("⚠")} ${guidelinesRelPath}: no longer used, but AGENTS.md or CLAUDE.md still mentions it, so update keeps it`
        : `  ${chalkStderr.yellow("⚠")} ${guidelinesRelPath}: no longer used by AI files, delete it when you're done with it`,
  );
}

/** `content` without the AI files section, which update rewrites. */
function withoutAiFilesSection(content: string | null): string {
  if (content === null) return "";
  const section = findMarkedSection(
    content,
    AGENTS_MD_START_MARKER,
    AGENTS_MD_END_MARKER,
  );
  return section.kind === "found"
    ? content.slice(0, section.start) + content.slice(section.end)
    : content;
}

// `npx convex dev` (when a coding agent runs it) and `npx convex ai-files
// install` write the docs pointer block in place of the AI files section.
function logPointerStatus(fileName: string): void {
  logMessage(
    `  ${chalkStderr.green("✔")} ${fileName}: points agents at the docs in the convex package`,
  );
}

function logMissingPointerStatus(fileName: string, hasDocs: boolean): void {
  logMessage(
    hasDocs
      ? `  ${chalkStderr.yellow("⚠")} ${fileName}: no Convex docs pointer yet — ${chalkStderr.bold("npx convex dev")} writes it`
      : `  ${chalkStderr.yellow("⚠")} ${fileName}: no Convex docs pointer yet — this convex package has no docs to point at`,
  );
}

// With docs in the installed convex package, `npx convex dev` swaps the old AI
// files section for the docs pointer. Without them, that section is what
// `npx convex ai-files install` writes.
function logAiFilesSectionStatus(fileName: string, hasDocs: boolean): void {
  logMessage(
    hasDocs
      ? `  ${chalkStderr.yellow("⚠")} ${fileName}: has the old Convex AI files section — ${chalkStderr.bold("npx convex dev")} replaces it with the docs pointer`
      : `  ${chalkStderr.green("✔")} ${fileName}: Convex section present`,
  );
}

function logAgentsMdStatus({
  agentsContent,
  hasDocs,
}: {
  agentsContent: string | null;
  hasDocs: boolean;
}): void {
  if (agentsContent === null) {
    logMissingPointerStatus("AGENTS.md", hasDocs);
    return;
  }

  const pointer = findMarkedSection(
    agentsContent,
    AGENT_DOCS_START_MARKER,
    AGENT_DOCS_END_MARKER,
  );
  if (pointer.kind === "found") {
    logPointerStatus("AGENTS.md");
    return;
  }
  if (pointer.kind === "unbalanced") {
    logMessage(
      `  ${chalkStderr.yellow("⚠")} AGENTS.md: Convex docs pointer markers are unbalanced — fix them by hand`,
    );
    return;
  }

  const aiFiles = findMarkedSection(
    agentsContent,
    AGENTS_MD_START_MARKER,
    AGENTS_MD_END_MARKER,
  );
  if (aiFiles.kind === "unbalanced") {
    logMessage(
      `  ${chalkStderr.yellow("⚠")} AGENTS.md: Convex AI files markers are unbalanced — fix them by hand`,
    );
    return;
  }
  if (aiFiles.kind !== "found") {
    logMissingPointerStatus("AGENTS.md", hasDocs);
    return;
  }

  logAiFilesSectionStatus("AGENTS.md", hasDocs);
}

function logClaudeMdStatus({
  claudeContent,
  agentsContent,
  hasDocs,
}: {
  claudeContent: string | null;
  agentsContent: string | null;
  hasDocs: boolean;
}): void {
  if (claudeContent === null) {
    logMissingPointerStatus("CLAUDE.md", hasDocs);
    return;
  }

  const pointer = findMarkedSection(
    claudeContent,
    AGENT_DOCS_START_MARKER,
    AGENT_DOCS_END_MARKER,
  );
  if (pointer.kind === "found") {
    logPointerStatus("CLAUDE.md");
    return;
  }
  if (pointer.kind === "unbalanced") {
    logMessage(
      `  ${chalkStderr.yellow("⚠")} CLAUDE.md: Convex docs pointer markers are unbalanced — fix them by hand`,
    );
    return;
  }

  if (importsAgentsMd(claudeContent)) {
    const agentsPointer =
      agentsContent !== null &&
      findMarkedSection(
        agentsContent,
        AGENT_DOCS_START_MARKER,
        AGENT_DOCS_END_MARKER,
      ).kind === "found";
    if (agentsPointer) {
      logMessage(
        `  ${chalkStderr.green("✔")} CLAUDE.md: imports AGENTS.md (points agents at the docs in the convex package)`,
      );
      return;
    }
  }

  const aiFiles = findMarkedSection(
    claudeContent,
    CLAUDE_MD_START_MARKER,
    CLAUDE_MD_END_MARKER,
  );
  if (aiFiles.kind === "unbalanced") {
    logMessage(
      `  ${chalkStderr.yellow("⚠")} CLAUDE.md: Convex AI files markers are unbalanced — fix them by hand`,
    );
    return;
  }
  if (aiFiles.kind !== "found") {
    logMissingPointerStatus("CLAUDE.md", hasDocs);
    return;
  }

  logAiFilesSectionStatus("CLAUDE.md", hasDocs);
}

export async function statusAiFiles({
  projectDir,
  convexDir,
  aiFilesConfig,
}: AiFilesPaths & {
  aiFilesConfig?: AiFilesProjectConfig | undefined;
}): Promise<void> {
  const guidelinesRelPath = path.relative(
    projectDir,
    guidelinesPathForConvexDir(convexDir),
  );

  // A project with the pointer turned off still hears about what older
  // versions left behind, just not about the pointer itself.
  const disabled = isAiFilesDisabled(aiFilesConfig);
  logMessage(
    disabled
      ? `Convex AI files: ${chalkStderr.yellow("disabled")} (the Convex docs pointer is turned off in convex.json)`
      : `Convex AI files: ${chalkStderr.green("enabled")}`,
  );

  const stateResult = await attemptReadAiState(convexDir);
  const state = stateResult.kind === "ok" ? stateResult.state : null;

  const [agentsContent, claudeContent, guidelinesFile, hasSkills] =
    await Promise.all([
      readFileOrNull(agentsMdPath(projectDir)),
      readFileOrNull(claudeMdPath(projectDir)),
      readFileOrNull(guidelinesPathForConvexDir(convexDir)),
      hasPreviouslyInstalledSkills({ projectDir, state }),
    ]);

  logGuidelinesStatus({
    guidelinesFile,
    guidelinesRelPath,
    state,
    mentioned: [agentsContent, claudeContent].some((content) =>
      withoutAiFilesSection(content).includes("guidelines.md"),
    ),
  });
  if (!disabled) {
    const hasDocs = (await findInstalledDocsDir(projectDir)) !== null;
    logAgentsMdStatus({ agentsContent, hasDocs });
    logClaudeMdStatus({ claudeContent, agentsContent, hasDocs });
  }
  if (hasSkills)
    logMessage(
      `  ${chalkStderr.yellow("⚠")} Convex agent skills: no longer used — run ${chalkStderr.bold("npx convex ai-files update")} to remove them`,
    );
}
