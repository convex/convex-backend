# version

This Convex project powers the endpoints available at
https://version.convex.dev.

They are used by the CLI to check for updates and to get the latest version of
the `convex` package and Cursor rules. The results are cached in the database.

There is no environment variable or anything else to set up.

## Security advisories

When a CLI on a vulnerable `convex` version calls `/v1/version`, the response
message lists the advisories affecting it instead of the usual update message.
The list in `convex/util/advisories.ts` is maintained by hand: when publishing
an advisory for the `convex` npm package, add its GHSA id, severity and
vulnerable range there.
