import path from "path";
import { chalkStderr } from "chalk";
import { logMessage } from "../../../bundler/log.js";
import { hashSha256 } from "../utils/hash.js";
import {
  type AiFilesPaths,
  agentsMdPath,
  claudeMdPath,
  guidelinesPathForConvexDir,
} from "./paths.js";
import {
  attemptReadFile,
  exhaustiveCheck,
  readFileOrNull,
  safelyDeleteFile,
} from "./utils.js";
import { type AiFilesState } from "./state.js";

export async function hasGuidelinesInstalled(
  convexDir: string,
): Promise<boolean> {
  const result = await attemptReadFile(guidelinesPathForConvexDir(convexDir));
  if (result.kind === "content") return true;
  if (result.kind === "empty" || result.kind === "not-found") return false;
  return exhaustiveCheck(result);
}

/**
 * Older versions of AI files wrote `convex/_generated/ai/guidelines.md`.
 * Agents now read the docs that ship in the convex package instead, so this
 * deletes that file when it's still the copy AI files wrote (its hash is
 * `state.guidelinesHash`) and nothing in AGENTS.md or CLAUDE.md mentions a
 * `guidelines.md`.
 * A copy with local changes is left alone and no longer tracked, so it's
 * only mentioned once.
 *
 * Runs after the AGENTS.md and CLAUDE.md sections are rewritten, which drops
 * our own mention of the file.
 */
export async function removeManagedGuidelinesFile({
  projectDir,
  convexDir,
  state,
}: AiFilesPaths & { state: AiFilesState }): Promise<void> {
  const filePath = guidelinesPathForConvexDir(convexDir);
  const relPath = path.relative(projectDir, filePath);
  const content = await readFileOrNull(filePath);
  if (content === null) {
    state.guidelinesHash = null;
    return;
  }
  if (state.guidelinesHash === null) return;

  if (hashSha256(content) !== state.guidelinesHash) {
    state.guidelinesHash = null;
    logMessage(
      chalkStderr.yellow(
        `Left ${relPath} alone: it has local changes. AI files no longer update it, so delete it when you're done with it.`,
      ),
    );
    return;
  }

  // Any mention counts, however the path is written (`./`, `@` imports).
  for (const name of [agentsMdPath(projectDir), claudeMdPath(projectDir)]) {
    if ((await readFileOrNull(name))?.includes("guidelines.md")) {
      logMessage(`Left ${relPath}: ${path.basename(name)} still mentions it.`);
      return;
    }
  }

  if (await safelyDeleteFile(filePath)) {
    state.guidelinesHash = null;
    logMessage(
      `${chalkStderr.green("✔")} Removed ${relPath}. Agents now read the Convex docs that ship in the convex package.`,
    );
  }
}
