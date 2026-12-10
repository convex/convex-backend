import { type } from "arktype";
import * as semver from "semver";
import { getGitHubHeaders, parseLinkHeader } from "./github";

export type AdvisorySeverity = "Critical" | "High" | "Medium" | "Low";

export type Advisory = {
  ghsaId: string;
  /** `null` when the advisory on GitHub has no severity. */
  severity: AdvisorySeverity | null;
  /** semver range of the `convex` npm package versions the advisory affects. */
  vulnerableRange: string;
};

const ADVISORIES_REPO = "convex/convex-backend";

export function advisoryUrl(ghsaId: string): string {
  return `https://github.com/${ADVISORIES_REPO}/security/advisories/${ghsaId}`;
}

/**
 * The advisories affecting `version`, in the order they're given, with one
 * entry per GHSA id.
 */
export function advisoriesAffecting(
  version: semver.SemVer,
  advisories: Advisory[],
): Advisory[] {
  const affecting = new Map<string, Advisory>();
  for (const advisory of advisories) {
    if (
      !affecting.has(advisory.ghsaId) &&
      semver.satisfies(version, advisory.vulnerableRange, {
        includePrerelease: true,
      })
    ) {
      affecting.set(advisory.ghsaId, advisory);
    }
  }
  return [...affecting.values()];
}

const GitHubAdvisory = type({
  ghsa_id: "string",
  severity: "string | null",
  withdrawn_at: "string | null",
  vulnerabilities: type({
    package: type({ ecosystem: "string", name: "string | null" }).or("null"),
    vulnerable_version_range: "string | null",
  })
    .array()
    .or("null"),
});

const SEVERITIES: Record<string, AdvisorySeverity> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
};

/**
 * Advisories with a lower severity, or with none, aren't worth interrupting the
 * CLI output for.
 */
const SHOWN_SEVERITIES: ReadonlySet<AdvisorySeverity> = new Set([
  "Critical",
  "High",
  "Medium",
]);

/**
 * Fetch the published, non-withdrawn advisories of
 * https://github.com/convex/convex-backend/security/advisories that affect the
 * `convex` npm package and have one of the `SHOWN_SEVERITIES`. An advisory
 * affecting several version ranges of the package becomes one `Advisory` per
 * range.
 */
export async function fetchConvexAdvisories(): Promise<Advisory[]> {
  const advisories: Advisory[] = [];
  let nextUrl = `https://api.github.com/repos/${ADVISORIES_REPO}/security-advisories?state=published&per_page=100`;

  while (nextUrl) {
    const response = await fetch(nextUrl, { headers: getGitHubHeaders() });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`GitHub API returned ${response.status}: ${text}`);
    }

    const page = GitHubAdvisory.array()(await response.json());
    if (page instanceof type.errors) {
      throw new Error("Invalid GitHub advisories response: " + page.summary);
    }
    for (const advisory of page) {
      advisories.push(...toConvexAdvisories(advisory));
    }

    const linkHeader = response.headers.get("Link");
    nextUrl = linkHeader ? (parseLinkHeader(linkHeader)["next"] ?? "") : "";
  }

  return advisories;
}

function toConvexAdvisories(advisory: typeof GitHubAdvisory.infer): Advisory[] {
  if (advisory.withdrawn_at !== null) return [];
  const severity =
    advisory.severity === null ? undefined : SEVERITIES[advisory.severity];
  if (severity === undefined || !SHOWN_SEVERITIES.has(severity)) return [];

  const advisories: Advisory[] = [];
  for (const vulnerability of advisory.vulnerabilities ?? []) {
    if (
      vulnerability.package?.ecosystem !== "npm" ||
      vulnerability.package.name !== "convex"
    ) {
      continue;
    }
    // GitHub separates the comparators of a range with commas
    // (`>= 1.15.0, < 1.41.0`), which semver doesn't accept. A blank range
    // would become `*`, marking every version as vulnerable, so skip it too.
    const githubRange = (vulnerability.vulnerable_version_range ?? "")
      .replaceAll(",", " ")
      .trim();
    const vulnerableRange =
      githubRange === "" ? null : semver.validRange(githubRange);
    if (vulnerableRange === null) {
      console.error(
        `Skipping ${advisory.ghsa_id}: invalid vulnerable version range ${JSON.stringify(vulnerability.vulnerable_version_range)}`,
      );
      continue;
    }
    advisories.push({ ghsaId: advisory.ghsa_id, severity, vulnerableRange });
  }
  return advisories;
}
