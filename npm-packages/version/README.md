# version

This Convex project powers the endpoints available at
https://version.convex.dev.

They are used by the CLI to check for updates and to get the latest version of
the `convex` package and Cursor rules. The results are cached in the database.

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
