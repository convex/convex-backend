import { Doc } from "../_generated/dataModel";
import { Chalk, type ChalkInstance } from "chalk";
import * as semver from "semver";
import { extractVersionFromHeader } from "./convexClientHeader";
import {
  type Advisory,
  type AdvisorySeverity,
  advisoriesAffecting,
  advisoryUrl,
} from "./advisories";

const chalk = new Chalk({
  level: 1, // Force chalk to output colors even in non-terminal environments
});

export function generateMessage(
  latestNpmVersion: Doc<"npmVersion">,
  convexClientHeader: string | null,
  knownAdvisories: Advisory[],
): string | null {
  const currentVersion = extractVersionFromHeader(convexClientHeader);

  if (!currentVersion) {
    return null;
  }

  const latestVersion = latestNpmVersion.value;

  // Parse versions using semver
  const current = semver.parse(currentVersion);
  const latest = semver.parse(latestVersion);

  if (!current || !latest) {
    return null;
  }

  const advisories = advisoriesAffecting(current, knownAdvisories);
  if (advisories.length > 0) {
    return vulnerabilityMessage(current, latest, advisories, knownAdvisories);
  }

  // 1.33.1 was published after we forgot to bump some clients off 1.33.0.
  // Don't show an update nag for this specific patch transition.
  if (semver.eq(current, "1.33.0") && semver.eq(latest, "1.33.1")) {
    return null;
  }

  // Check if an update is available
  if (semver.gte(currentVersion, latestVersion)) {
    return null; // No update needed
  }

  // Determine update type
  const updateType = semver.diff(current, latest)!; // not equal ⇒ not null

  // Format the message with chalk
  const message = `${chalk.cyan(`A ${updateType} update is available for Convex`)} ${chalk.dim(`(${currentVersion} → ${latestVersion})`)}
${changelogLine()}`;

  return message;
}

function changelogLine(): string {
  return `${chalk.dim("Changelog:")} ${chalk.underline("https://github.com/convex/convex-js/blob/main/CHANGELOG.md#changelog")}`;
}

const SEVERITY_STYLES: Record<AdvisorySeverity, ChalkInstance> = {
  Critical: chalk.bold.red,
  High: chalk.red,
  Medium: chalk.yellow,
  Low: chalk.dim,
};

function vulnerabilityMessage(
  current: semver.SemVer,
  latest: semver.SemVer,
  advisories: Advisory[],
  knownAdvisories: Advisory[],
): string {
  const count =
    advisories.length === 1
      ? "a known security vulnerability"
      : `${advisories.length} known security vulnerabilities`;
  const lines = [chalk.bold.red(`⚠ convex@${current.version} has ${count}`)];
  for (const { ghsaId, severity } of advisories) {
    lines.push(
      `  ${chalk.dim("•")} ${terminalLink(chalk.underline(ghsaId), advisoryUrl(ghsaId))}${severity === null ? "" : ` ${SEVERITY_STYLES[severity](`(${severity})`)}`}`,
    );
  }
  lines.push("");
  if (advisoriesAffecting(latest, knownAdvisories).length === 0) {
    const them = advisories.length === 1 ? "it" : "them";
    const recommendation =
      latest.major === current.major
        ? `We recommend this non-breaking update to fix ${them}:`
        : `We recommend this update to fix ${them}:`;
    lines.push(
      `  ${recommendation} ${chalk.bold(`npm install convex@${latest.version}`)}`,
    );
  }
  lines.push(`  ${changelogLine()}`);
  return lines.join("\n");
}

/**
 * OSC 8 hyperlink. Terminals without OSC 8 support show only `text`, which is
 * the GHSA id the user can still search for.
 */
function terminalLink(text: string, url: string): string {
  return `\x1b]8;;${url}\x1b\\${text}\x1b]8;;\x1b\\`;
}
