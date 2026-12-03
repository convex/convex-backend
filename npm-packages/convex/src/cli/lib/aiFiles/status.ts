import path from "path";
import { chalkStderr } from "chalk";
import { logMessage } from "../../../bundler/log.js";
import {
  AGENTS_MD_START_MARKER,
  AGENTS_MD_END_MARKER,
  agentsMdConvexSection,
} from "../../codegen_templates/agentsmd.js";
import {
  CLAUDE_MD_START_MARKER,
  CLAUDE_MD_END_MARKER,
  claudeMdConvexSection,
} from "../../codegen_templates/claudemd.js";
import {
  AGENT_DOCS_START_MARKER,
  AGENT_DOCS_END_MARKER,
} from "../../codegen_templates/agentDocsPointer.js";
import { getVersion } from "../versionApi.js";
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
import {
  contentHasAgentDocsPointer,
  findMarkedSection,
  readFileOrNull,
} from "./utils.js";
import { importsAgentsMd } from "./agentDocsPointer.js";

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

function logAgentsMdStatus({
  agentsContent,
  state,
}: {
  agentsContent: string | null;
  state: AiFilesState | null;
}): void {
  if (agentsContent === null) {
    logMessage(
      `  ${chalkStderr.yellow("⚠")} AGENTS.md: Convex section missing — run ${chalkStderr.bold("npx convex ai-files install")} to reinstall`,
    );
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
    logMessage(
      `  ${chalkStderr.yellow("⚠")} AGENTS.md: Convex section missing — run ${chalkStderr.bold("npx convex ai-files install")} to reinstall`,
    );
    return;
  }

  const currentHash = hashSha256(agentsMdConvexSection());
  if (
    state !== null &&
    state.agentsMdSectionHash !== null &&
    state.agentsMdSectionHash !== currentHash
  ) {
    logMessage(
      `  ${chalkStderr.yellow("⚠")} AGENTS.md: Convex section out of date — run ${chalkStderr.bold("npx convex ai-files update")}`,
    );
  } else {
    logMessage(
      `  ${chalkStderr.green("✔")} AGENTS.md: Convex section present, up to date`,
    );
  }
}

function logClaudeMdStatus({
  claudeContent,
  agentsContent,
  state,
}: {
  claudeContent: string | null;
  agentsContent: string | null;
  state: AiFilesState | null;
}): void {
  if (claudeContent === null) {
    logMessage(
      `  ${chalkStderr.yellow("⚠")} CLAUDE.md: missing - run ${chalkStderr.bold("npx convex ai-files install")} to create it`,
    );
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
    logMessage(
      `  ${chalkStderr.yellow("⚠")} CLAUDE.md: no Convex section present - run ${chalkStderr.bold("npx convex ai-files update")} to add it`,
    );
    return;
  }

  const currentHash = hashSha256(claudeMdConvexSection());
  if (
    state !== null &&
    state.claudeMdHash !== null &&
    state.claudeMdHash !== currentHash
  ) {
    logMessage(
      `  ${chalkStderr.yellow("⚠")} CLAUDE.md: Convex section out of date - run ${chalkStderr.bold("npx convex ai-files update")}`,
    );
  } else {
    logMessage(
      `  ${chalkStderr.green("✔")} CLAUDE.md: Convex section present, up to date`,
    );
  }
}

function logSkillsStatus({
  state,
  canonicalAgentSkillsSha,
  networkAvailable,
}: {
  state: AiFilesState | null;
  canonicalAgentSkillsSha: string | null;
  networkAvailable: boolean;
}): void {
  if (state === null) {
    logMessage(
      `  ${chalkStderr.yellow("⚠")} Agent skills: installation status unknown (AI files state missing or invalid). Run ${chalkStderr.bold("npx convex ai-files install")} to install or refresh`,
    );
    return;
  }
  if (state.agentSkillsSha === null) {
    logMessage(
      `  ${chalkStderr.yellow("⚠")} Agent skills: not installed — run ${chalkStderr.bold("npx convex ai-files install")} to install`,
    );
    return;
  }

  const isStale =
    networkAvailable &&
    canonicalAgentSkillsSha !== null &&
    state.agentSkillsSha !== null &&
    state.agentSkillsSha !== canonicalAgentSkillsSha;

  if (isStale) {
    logMessage(
      `  ${chalkStderr.yellow("⚠")} Agent skills: installed, out of date — run ${chalkStderr.bold("npx convex ai-files update")}`,
    );
  } else {
    logMessage(
      `  ${chalkStderr.green("✔")} Agent skills: installed${networkAvailable ? ", up to date" : ""}`,
    );
  }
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

  if (isAiFilesDisabled(aiFilesConfig)) {
    logMessage(`Convex AI files: ${chalkStderr.yellow("disabled")}`);
    logMessage(
      `  Run ${chalkStderr.bold("npx convex ai-files enable")} to re-enable.`,
    );
    return;
  }

  const stateResult = await attemptReadAiState(convexDir);

  const [agentsContent, claudeContent] = await Promise.all([
    readFileOrNull(agentsMdPath(projectDir)),
    readFileOrNull(claudeMdPath(projectDir)),
  ]);
  if (
    stateResult.kind !== "ok" &&
    ![agentsContent, claudeContent].some(contentHasAgentDocsPointer)
  ) {
    logMessage(`Convex AI files: ${chalkStderr.yellow("not installed")}`);
    logMessage(
      `Run ${chalkStderr.bold("npx convex ai-files install")} to get started.`,
    );
    return;
  }

  const state = stateResult.kind === "ok" ? stateResult.state : null;

  logMessage(`Convex AI files: ${chalkStderr.green("enabled")}`);

  const [versionData, guidelinesFile] = await Promise.all([
    getVersion(),
    readFileOrNull(guidelinesPathForConvexDir(convexDir)),
  ]);

  const networkAvailable = versionData.kind === "ok";
  const canonicalAgentSkillsSha = networkAvailable
    ? versionData.data.agentSkillsSha
    : null;

  logGuidelinesStatus({
    guidelinesFile,
    guidelinesRelPath,
    state,
    mentioned: [agentsContent, claudeContent].some((content) =>
      withoutAiFilesSection(content).includes("guidelines.md"),
    ),
  });
  logAgentsMdStatus({ agentsContent, state });
  logClaudeMdStatus({ claudeContent, agentsContent, state });
  logSkillsStatus({ state, canonicalAgentSkillsSha, networkAvailable });
}
