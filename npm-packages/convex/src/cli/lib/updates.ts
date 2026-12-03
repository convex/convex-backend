import path from "path";
import { logMessage } from "../../bundler/log.js";
import type { Context } from "../../bundler/context.js";
import { readProjectConfig } from "./config.js";
import { functionsDir } from "./utils/utils.js";
import {
  checkAiFilesStalenessAndLog,
  isAiFilesDisabled,
} from "./aiFiles/index.js";
import { agentDocsUpgradeNudge } from "./aiFiles/agentDocsPointer.js";
import { commandUsesDeployKey } from "./deploymentSelection.js";
import { getVersion } from "./versionApi.js";
import { version as installedVersion } from "../version.js";

/**
 * Fetch the latest version data, log any server nag message, and warn if
 * Convex AI files are out of date. Both checks share the one getVersion()
 * round-trip. The server only sends a message when a newer convex is out, and
 * then an agent also gets a line saying its bundled docs are out of date.
 */
export async function checkVersionAndAiFilesStaleness(ctx: Context) {
  const version = await getVersion();
  if (version.kind === "error") return;

  if (version.data.message) logMessage(version.data.message);

  try {
    const { configPath, projectConfig } = await readProjectConfig(ctx);
    const aiFilesConfig = projectConfig.aiFiles;
    const projectDir = path.resolve(path.dirname(configPath));
    if (version.data.message) {
      const nudge = await agentDocsUpgradeNudge({
        projectDir,
        aiFilesConfig,
        installedVersion,
        signedInWithDeployKey: commandUsesDeployKey(ctx),
      });
      if (nudge !== null) logMessage(nudge);
    }
    if (isAiFilesDisabled(aiFilesConfig)) return;
    const convexDir = path.resolve(functionsDir(configPath, projectConfig));
    await checkAiFilesStalenessAndLog({
      canonicalAgentSkillsSha: version.data.agentSkillsSha,
      aiFilesConfig,
      projectDir,
      convexDir,
    });
  } catch {
    // Non-fatal: skip staleness check if project config can't be resolved.
  }
}
