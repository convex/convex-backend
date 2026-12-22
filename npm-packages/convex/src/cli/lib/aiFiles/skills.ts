import child_process from "child_process";
import path from "path";
// eslint-disable-next-line no-restricted-imports
import { promises as fs } from "fs";
import { chalkStderr } from "chalk";
import { logMessage } from "../../../bundler/log.js";
import { getVersion, fetchAgentSkillsCatalog } from "../versionApi.js";
import { type AiFilesState } from "./state.js";
import { exhaustiveCheck } from "./utils.js";

/**
 * Runs `npx skills remove <name...> --yes` to surgically remove only the
 * Convex-managed skills, leaving any skills from other sources intact.
 */
function runSkillsRemove({
  cwd,
  skillNames,
}: {
  cwd: string;
  skillNames: string[];
}): Promise<boolean> {
  return runSkillsCommand(cwd, ["remove", ...skillNames, "--yes"]).then(
    ({ ok }) => ok,
  );
}

/**
 * This function exists so we have a way to stop the CLI running `npx skills`
 * without pushing a new version of the convex CLI
 */
async function shouldRunSkillsCli(): Promise<boolean> {
  const versionData = await getVersion();

  if (versionData.kind === "error") return true;

  if (versionData.kind === "ok") {
    if (versionData.data.disableSkillsCli) {
      const message =
        versionData.data.disableSkillsCliMessage ??
        "Agent skills are temporarily disabled.";
      logMessage(chalkStderr.yellow(message));
      return false;
    }
    return true;
  }

  return exhaustiveCheck(versionData);
}

/**
 * Remove the skills-lock.json file if it only contains skills that we
 * are removing. The `npx skills remove` command leaves the lockfile behind
 * even when it's logically empty.
 */
async function removeSkillsLockIfEmpty({
  projectDir,
  removedSkillNames,
}: {
  projectDir: string;
  removedSkillNames: string[];
}): Promise<boolean> {
  const lockPath = path.join(projectDir, "skills-lock.json");
  try {
    const content = await fs.readFile(lockPath, "utf8");
    const lock = JSON.parse(content);

    if (
      !lock ||
      typeof lock !== "object" ||
      !lock.skills ||
      typeof lock.skills !== "object"
    ) {
      return false;
    }

    const remainingSkills = Object.keys(lock.skills).filter(
      (name) => !removedSkillNames.includes(name),
    );

    if (remainingSkills.length === 0) {
      await fs.unlink(lockPath);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

// Versions from before the GitHub org was renamed installed from
// get-convex/agent-skills, and the lock file keeps that name.
const CONVEX_SKILLS_SOURCES = [
  "convex/agent-skills",
  "get-convex/agent-skills",
];

/**
 * Whether skills-lock.json lists a skill that came from the Convex agent
 * skills repo.
 */
async function hasConvexSkillsInLock(projectDir: string): Promise<boolean> {
  try {
    const lock = JSON.parse(
      await fs.readFile(path.join(projectDir, "skills-lock.json"), "utf8"),
    );
    if (!lock || typeof lock !== "object") return false;
    if (!lock.skills || typeof lock.skills !== "object") return false;
    return Object.values(lock.skills).some(
      (skill) =>
        skill !== null &&
        typeof skill === "object" &&
        "source" in skill &&
        typeof skill.source === "string" &&
        CONVEX_SKILLS_SOURCES.includes(skill.source),
    );
  } catch {
    return false;
  }
}

/**
 * Whether the project shows that `npx convex ai-files install` added Convex
 * agent skills: a SHA in the state, or a skills-lock.json entry from the
 * Convex agent skills repo.
 */
export async function hasPreviouslyInstalledSkills({
  projectDir,
  state,
}: {
  projectDir: string;
  state: AiFilesState | null;
}): Promise<boolean> {
  return (
    (state !== null && state.agentSkillsSha !== null) ||
    (await hasConvexSkillsInLock(projectDir))
  );
}

/**
 * Remove the Convex agent skills an earlier `npx convex ai-files install`
 * added, and clear the SHA recorded for them in the state. `npx skills` only
 * runs for a project that shows it has them.
 *
 * Best effort: a failure logs a warning and leaves the SHA in place, so the
 * next run tries again.
 */
export async function removePreviouslyInstalledSkills({
  projectDir,
  state,
}: {
  projectDir: string;
  state: AiFilesState;
}): Promise<void> {
  if (!(await hasPreviouslyInstalledSkills({ projectDir, state }))) return;

  const catalog = await fetchAgentSkillsCatalog();
  if (catalog.kind === "error") {
    logMessage(
      chalkStderr.yellow(
        "Could not fetch the list of Convex agent skills, so the installed ones were left in place.",
      ),
    );
    return;
  }

  const status = await removeInstalledSkills({
    projectDir,
    skillNames: catalog.data.skills.map(({ skillName }) => skillName),
  });
  if (status === "removed") state.agentSkillsSha = null;
}

export type RemoveInstalledSkillsStatus = "unchanged" | "removed" | "failed";

/**
 * Remove Convex-managed agent skills and clean up the lock file if empty.
 * Returns whether removal was skipped, succeeded, or failed.
 */
export async function removeInstalledSkills({
  projectDir,
  skillNames,
}: {
  projectDir: string;
  skillNames: string[];
}): Promise<RemoveInstalledSkillsStatus> {
  if (skillNames.length === 0) return "unchanged";
  if (!(await shouldRunSkillsCli())) return "unchanged";

  logMessage(`Removing Convex agent skills: ${skillNames.join(", ")}`);
  const skillsOk = await runSkillsRemove({ cwd: projectDir, skillNames });
  if (!skillsOk) {
    logMessage(
      chalkStderr.yellow(
        "Could not remove agent skills automatically. Remove them manually with: npx skills remove",
      ),
    );
    return "failed";
  }

  const lockRemoved = await removeSkillsLockIfEmpty({
    projectDir,
    removedSkillNames: skillNames,
  });

  if (lockRemoved)
    logMessage(`${chalkStderr.green("✔")} Deleted skills-lock.json.`);

  return "removed";
}

function runSkillsCommand(
  cwd: string,
  args: string[],
): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    const proc = child_process.spawn(
      "npx",
      ["--yes", "skills@latest", ...args],
      {
        cwd,
        stdio: "pipe",
        // .cmd files on Windows require shell execution.
        shell: process.platform === "win32",
      },
    );
    let capturedOutput = "";
    proc.stdout?.on("data", (chunk) => {
      capturedOutput += chunk.toString();
    });
    proc.stderr?.on("data", (chunk) => {
      capturedOutput += chunk.toString();
    });
    proc.on("close", (code) => {
      if (code !== 0 && capturedOutput.trim().length > 0) {
        const lines = capturedOutput.trim().split(/\r?\n/);
        const tail = lines.slice(-10).join("\n");
        logMessage(chalkStderr.gray(`skills output (tail):\n${tail}`));
      }
      resolve({ ok: code === 0, output: capturedOutput });
    });
    proc.on("error", () => resolve({ ok: false, output: capturedOutput }));
  });
}
