# version

This Convex project powers the endpoints available at
https://version.convex.dev.

The CLI checks for updates here. The database caches the latest versions of the
`convex` package and the local backend.

Older CLIs download `/v1/guidelines` and `/v1/cursor_rules` and compare them
with the hashes from `/v1/version`. The frozen guidelines and Cursor rules are
in [`legacyGuidance.ts`](convex/util/legacyGuidance.ts). Clients before 1.31.0
use database calls without table names, so they get the earlier rules from
[`oldCursorRules.ts`](convex/util/oldCursorRules.ts). Current projects use the
docs shipped in the `convex` package.

There is no environment variable or anything else to set up.

## Security advisories

When a CLI on a vulnerable `convex` version calls `/v1/version`, the response
message lists the advisories affecting it instead of the usual update message. A
cron job syncs the `securityAdvisories` table every hour from the published
advisories of
[convex/convex-backend](https://github.com/convex/convex-backend/security/advisories)
that affect the `convex` npm package, leaving out Low severity ones. To sync
right after publishing an advisory, run
`npx convex run securityAdvisories:refresh --prod`.
