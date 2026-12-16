/**
 * Every host a machine has to reach to use Convex's cloud from the CLI or as
 * an agent, and what each is for. This is the one list:
 *
 * - `FetchNetworkError.describe()` in utils/utils.ts prints the hosts when a
 *   proxy refuses a request.
 * - The table in npm-packages/docs/static/auth.md has the same rows.
 *   networkHosts.test.ts fails when the two differ.
 *
 * A host goes here when the CLI or the agent sign-up flow sends requests to
 * it, including to read auth.md. Hosts the CLI only prints as links, like
 * dashboard.convex.dev, do not. Neither does apiauth.convex.dev, because
 * password login needs a WorkOS secret that only Convex has.
 */
export const CONVEX_NETWORK_HOSTS: readonly {
  host: string;
  usedFor: string;
}[] = [
  {
    host: "api.convex.dev",
    usedFor: "Setting up a project, deploy keys, and `npx convex deploy`",
  },
  {
    host: "auth.convex.dev",
    usedFor:
      "Registering an agent, your user's claim of the project, and `npx convex login`",
  },
  {
    host: "version.convex.dev",
    usedFor:
      "The CLI's check for a newer release, and which local backend to download",
  },
  {
    host: "*.convex.cloud",
    usedFor: "Your deployment. `npx convex deploy` pushes your code here",
  },
  {
    host: "*.convex.site",
    usedFor: "Your deployment's HTTP actions, and an app served by Convex",
  },
  {
    host: "docs.convex.dev",
    usedFor: "The current version of this guide, and the API reference",
  },
];
