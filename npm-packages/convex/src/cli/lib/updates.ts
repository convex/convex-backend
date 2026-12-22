import path from "path";
import { logMessage } from "../../bundler/log.js";
import type { Context } from "../../bundler/context.js";
import { readProjectConfig } from "./config.js";
import { agentDocsUpgradeNudge } from "./aiFiles/agentDocsPointer.js";
import { commandUsesDeployKey } from "./deploymentSelection.js";
import { getVersion } from "./versionApi.js";
import { version as installedVersion } from "../version.js";

/**
 * Fetch the latest version data and log any server nag message. The server
 * only sends a message when a newer convex is out, and then an agent also
 * gets a line saying its bundled docs are out of date.
 */
export async function checkVersionAndAiFilesStaleness(ctx: Context) {
  const version = await getVersion();
  if (version.kind === "error") return;

  if (!version.data.message) return;
  logMessage(version.data.message);

  try {
    const { configPath, projectConfig } = await readProjectConfig(ctx);
    const nudge = await agentDocsUpgradeNudge({
      projectDir: path.resolve(path.dirname(configPath)),
      aiFilesConfig: projectConfig.aiFiles,
      installedVersion,
      signedInWithDeployKey: commandUsesDeployKey(ctx),
    });
    if (nudge !== null) logMessage(nudge);
  } catch {
    // Non-fatal: the upgrade line is skipped if project config can't be resolved.
  }
}
