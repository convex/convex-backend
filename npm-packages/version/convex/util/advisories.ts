import * as semver from "semver";

export type AdvisorySeverity = "Critical" | "High" | "Medium" | "Low";

export type Advisory = {
  ghsaId: string;
  severity: AdvisorySeverity;
  /** semver range of the `convex` npm package versions the advisory affects. */
  vulnerableRange: string;
};

/**
 * Published advisories for the `convex` npm package, from
 * https://github.com/convex/convex-backend/security/advisories. Curated by hand
 * so that only advisories worth interrupting the CLI output for are listed.
 *
 * TODO: Sync this list automatically from the GitHub security advisories API
 * (`GET /repos/convex/convex-backend/security-advisories`), which has the GHSA
 * id, severity and vulnerable range of each advisory for the `convex` package.
 */
export const ADVISORIES: Advisory[] = [
  {
    ghsaId: "GHSA-x7w9-v9f4-288p",
    severity: "High",
    vulnerableRange: ">=1.15.0 <1.41.0",
  },
  {
    ghsaId: "GHSA-p8mc-r577-q897",
    severity: "High",
    vulnerableRange: ">=1.22.0 <1.41.0",
  },
  {
    ghsaId: "GHSA-qw8j-4xj7-6f28",
    severity: "High",
    vulnerableRange: ">=1.41.0 <1.48.0",
  },
  {
    ghsaId: "GHSA-9mw5-7p28-rvv4",
    severity: "Medium",
    vulnerableRange: ">=1.32.0 <1.48.0",
  },
];

export function advisoryUrl(ghsaId: string): string {
  return `https://github.com/convex/convex-backend/security/advisories/${ghsaId}`;
}

/** The advisories affecting `version`, in the order they're listed. */
export function advisoriesAffecting(
  version: semver.SemVer,
  advisories: Advisory[] = ADVISORIES,
): Advisory[] {
  return advisories.filter((advisory) =>
    semver.satisfies(version, advisory.vulnerableRange, {
      includePrerelease: true,
    }),
  );
}
