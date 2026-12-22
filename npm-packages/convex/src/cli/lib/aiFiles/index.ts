import * as Sentry from "@sentry/node";
import path from "path";
// eslint-disable-next-line no-restricted-imports
import { promises as fs } from "fs";
import { chalkStderr } from "chalk";
import { logMessage } from "../../../bundler/log.js";
import { fetchAgentSkillsCatalog } from "../versionApi.js";
import {
  type AiFilesPaths,
  agentsMdPath,
  aiDirForConvexDir,
  claudeMdPath,
} from "./paths.js";
import { removeManagedGuidelinesFile } from "./guidelinesmd.js";
import {
  captureUnexpectedFsError,
  installAgentDocsPointer,
  removeAgentDocsPointer,
} from "./agentDocsPointer.js";
import { readAiStateOrDefault, writeAiState } from "./state.js";
import { type AiFilesProjectConfig } from "../config.js";
import {
  AGENTS_MD_END_MARKER,
  AGENTS_MD_START_MARKER,
} from "../../codegen_templates/agentsmd.js";
import {
  contentHasAgentDocsPointer,
  findMarkedSection,
  readFileOrNull,
} from "./utils.js";
import {
  applyAgentsMdSection,
  attemptToRemoveAgentsMdSection,
} from "./agentsmd.js";
import {
  applyClaudeMdSection,
  attemptToRemoveClaudeMdSection,
} from "./claudemd.js";
import {
  removeInstalledSkills,
  removePreviouslyInstalledSkills,
} from "./skills.js";
import { removeLegacyCursorRulesFile as removeLegacyCursorRules } from "./cursorrules.js";

type InstallAiFilesResult =
  | { kind: "success" }
  | { kind: "error"; message: string };

/**
 * Install or refresh all Convex AI files.
 *
 * Reads the existing state if present, or starts from a blank one for a
 * fresh install.
 *
 * AGENTS.md and CLAUDE.md get the docs pointer block, which points agents at
 * the docs that ship in the convex package. A package without docs (built
 * from the open source repo) gets the AI files section instead, which points
 * at docs.convex.dev. The guidelines file and the agent skills older versions
 * installed are removed (see `removeManagedGuidelinesFile` and
 * `removePreviouslyInstalledSkills`).
 *
 * Writes everything it can even when an AGENTS.md or CLAUDE.md write fails,
 * and returns an error if one did.
 */
export async function installAiFiles({
  projectDir,
  convexDir,
}: AiFilesPaths): Promise<InstallAiFilesResult> {
  const state = await readAiStateOrDefault(convexDir);

  const pointer = await attemptStep("write AGENTS.md and CLAUDE.md", async () =>
    installAgentDocsPointer(projectDir),
  );
  let filesFailed = pointer === null || pointer === "failed";
  if (pointer === "no-docs") {
    filesFailed =
      (await attemptStep("write AGENTS.md", async () => {
        await applyAgentsMdSection({ projectDir, state });
        return !(await hasUnbalancedSection(agentsMdPath(projectDir)));
      })) !== true;
    // If AGENTS.md didn't get the section, CLAUDE.md is left as it is too,
    // so Claude Code doesn't lose its copy.
    if (!filesFailed)
      filesFailed =
        (await attemptStep("write CLAUDE.md", async () => {
          await applyClaudeMdSection({ projectDir, state });
          return !(await hasUnbalancedSection(claudeMdPath(projectDir)));
        })) !== true;
  }
  const guidelinesChecked = await attemptStep(
    "check the old guidelines.md",
    async () => {
      await removeManagedGuidelinesFile({ projectDir, convexDir, state });
      return true;
    },
  );
  if (guidelinesChecked === null) filesFailed = true;
  await removePreviouslyInstalledSkills({ projectDir, state });
  await removeLegacyCursorRules(projectDir);
  await writeAiState({ state, convexDir });

  if (filesFailed) {
    return {
      kind: "error",
      message:
        "Some Convex AI files could not be installed. See the messages above.",
    };
  }
  return { kind: "success" };
}

/**
 * Runs one step of the install, so a filesystem error in it doesn't stop the
 * rest. Says what failed and returns null if it throws.
 */
async function attemptStep<T>(
  what: string,
  step: () => Promise<T>,
): Promise<T | null> {
  try {
    return await step();
  } catch (error) {
    logMessage(chalkStderr.yellow(`Couldn't ${what} (${String(error)}).`));
    captureUnexpectedFsError(error);
    return null;
  }
}

/**
 * Whether the AI files markers in `filePath` are missing a half or repeated,
 * so the section couldn't be written. A file with the docs pointer is left
 * alone on purpose, so it doesn't count.
 */
async function hasUnbalancedSection(filePath: string): Promise<boolean> {
  const content = await readFileOrNull(filePath);
  return (
    content !== null &&
    !contentHasAgentDocsPointer(content) &&
    findMarkedSection(content, AGENTS_MD_START_MARKER, AGENTS_MD_END_MARKER)
      .kind === "unbalanced"
  );
}

export function isAiFilesDisabled(
  aiFilesConfig: AiFilesProjectConfig | undefined,
): boolean {
  if (aiFilesConfig?.enabled !== undefined)
    return aiFilesConfig.enabled === false;
  return aiFilesConfig?.disableStalenessMessage === true;
}

export type RemoveAiFilesResult =
  | { kind: "success" }
  | { kind: "error"; message: string };

/**
 * Remove all Convex AI files from the project.
 * Called by `npx convex ai-files remove`.
 */
export async function removeAiFiles({
  projectDir,
  convexDir,
}: AiFilesPaths): Promise<RemoveAiFilesResult> {
  const agentSkillsCatalog = await fetchAgentSkillsCatalog();
  if (agentSkillsCatalog.kind === "error") {
    return {
      kind: "error",
      message:
        "Could not fetch canonical agent skills from version.convex.dev. Aborting `convex ai-files remove`.",
    };
  }

  const removals = [
    (await removeAgentDocsPointer(projectDir, "")).kind === "removed",
    await attemptToRemoveAgentsMdSection(projectDir),
    await attemptToRemoveClaudeMdSection(projectDir),
    (await removeInstalledSkills({
      projectDir,
      skillNames: agentSkillsCatalog.data.skills.map(
        ({ skillName }) => skillName,
      ),
    })) === "removed",
    await removeLegacyCursorRules(projectDir),
    await attemptToDeleteAiDir({ projectDir, convexDir }),
  ];

  if (removals.some(Boolean)) logMessage("Convex AI files removed.");
  else logMessage("No Convex AI files found — nothing to remove.");
  return { kind: "success" };
}

async function attemptToDeleteAiDir({
  projectDir,
  convexDir,
}: AiFilesPaths): Promise<boolean> {
  const aiDir = aiDirForConvexDir(convexDir);
  const relPath = path.relative(projectDir, aiDir);
  try {
    await fs.rm(aiDir, { recursive: true });
    logMessage(`${chalkStderr.green("✔")} Deleted ${relPath}/`);
    return true;
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return false;
    Sentry.captureException(error);
    logMessage(
      chalkStderr.yellow(`Could not delete ${relPath}/. Remove it manually.`),
    );
    return false;
  }
}
