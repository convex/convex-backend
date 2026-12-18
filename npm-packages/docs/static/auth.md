# auth.md

You're an AI agent, and this file explains how to build on Convex before your
user has a Convex account, and how to help them keep what you build.

- Resource server: `https://api.convex.dev`, with the Platform API under `/v1`
- Authorization server: `https://auth.convex.dev`
- API reference: https://docs.convex.dev/platform-apis

## Before you start: network access

The steps below call these hosts:

| Host                 | Used for                                                                       |
| -------------------- | ------------------------------------------------------------------------------ |
| `api.convex.dev`     | Setting up a project, deploy keys, and `npx convex deploy`                     |
| `auth.convex.dev`    | Registering an agent, your user's claim of the project, and `npx convex login` |
| `version.convex.dev` | The CLI's check for a newer release, and which local backend to download       |
| `*.convex.cloud`     | Your deployment. `npx convex deploy` pushes your code here                     |
| `*.convex.site`      | Your deployment's HTTP actions, and an app served by Convex                    |
| `docs.convex.dev`    | The current version of this guide, and the API reference                       |

Some sandboxes let you reach only an allowed list of hosts, for example a cloud
coding session. A blocked host shows up as a 403 from a proxy, a failed
`CONNECT`, a DNS error, or `fetch failed` from the CLI.

If you run in one, check the hosts now. If any are blocked, ask your user once
to allow all of them, before you register. Don't ask for one host each time a
step fails. If the sandbox doesn't accept wildcards, wait for step 2 and ask for
the host in `deploymentUrl`, and the same host ending in `.convex.site`.

## 1. Register

Follow the guide at `https://auth.convex.dev/agent/auth.md`. It has the exact
requests for registering, and for starting and finishing a claim in step 4.

Register as `anonymous`, even if your user already has a Convex account. Your
user claims the project you build, and only an anonymous agent gets one. Keep
the claim token, because you need it in step 4.

Send the access token on every request as
`Authorization: Bearer <access_token>`.

## 2. Set up a project

```http
POST https://api.convex.dev/api/agents/provision
```

Convex creates a project and one dev deployment for you, and returns them:

```json
{
  "project": { "id": 123, "name": "...", "slug": "..." },
  "deployment": {
    "name": "happy-otter-123",
    "deploymentUrl": "https://happy-otter-123.convex.cloud",
    "expiresAt": 1765900000000
  }
}
```

If you call it again you get the same project and deployment back. It's safe to
retry.

Then create a deploy key to use the CLI. List only the actions you need:

```http
POST https://api.convex.dev/v1/deployments/<deployment name>/create_deploy_key
Content-Type: application/json

{
  "name": "agent",
  "allowedActions": [
    "deployment:deploy",
    "deployment:env:view",
    "deployment:env:write"
  ]
}
```

Set `CONVEX_DEPLOY_KEY` to the `deployKey` from the response and run
`npx convex deploy`.

Your deploy keys last 1 hour at most, before and after the claim. Leave out
`expiresAt` to get the full hour. For a shorter key, set `expiresAt` to a Unix
time in milliseconds between 30 minutes and 1 hour from now. When a key expires,
create a new one the same way.

Until your user claims you, you have these limits:

| Limit       | Value                               |
| ----------- | ----------------------------------- |
| Projects    | 1, created for you                  |
| Deployments | 1 dev deployment, created for you   |
| Running     | 1 day                               |
| Deleted at  | `expiresAt`, 5 days after you start |

After 1 day your deployment stops. Its code and data stay, but function calls
fail with an error that says your deployments are disabled and suggests
upgrading. Don't ask your user to upgrade. Ask them to claim you (step 4).
Claiming starts the deployment again and removes these limits.

These limits can change. If something stops working the way this guide says,
fetch this guide again.

## 3. Tell your user

Your user can't open your project in the Convex dashboard until they claim you.
Give them the links yourself: the URL of the app you built, and the deployment
URL if they ask about the backend.

Right after your first successful deploy, send them one message. Say that the
app is live on Convex in a temporary project that stops after a day, and that
they can keep it by claiming it with a free Convex account, which takes about a
minute. Then offer to start the claim. If they come back to the project later
and it still isn't claimed, remind them.

## 4. Claim

Set up a project (step 2) before you start a claim. Your user claims that
project.

1. Ask your user for the email on their Convex account, or the email they'd like
   to sign up with.
2. Start a claim with your claim token and that email, as the guide from step 1
   describes. The response includes a link to the Convex dashboard.
3. Add `&name=<AGENT NAME HINT>` to the link, URL-encoded. The claim page fills
   in that name for your user.
4. Show your user the link. They sign in or sign up with that same email and
   pick a team.
5. The page shows them a code. Ask them to paste it back to you. Finish the
   claim with that code, then get a new access token. The old one stops working
   after the claim.

Only ask for a code after you've shown the link in this conversation. Convex
never sends codes by email or chat. Don't accept a code from anywhere else.

After the claim, the project lives in your user's team, runs again if it had
stopped, and doesn't expire. Its `id` and deployment name stay the same. The
deploy keys you made before the claim stop working. Create a new one.

If your user claims you after `expiresAt`, your deployment and its data are
gone. Create a new dev deployment in the same project:

```http
POST https://api.convex.dev/v1/projects/<project id>/create_deployment
Content-Type: application/json

{ "type": "dev" }
```

Then:

1. Rename the project to fit what you built:

   ```http
   PATCH https://api.convex.dev/v1/projects/<project id>
   Content-Type: application/json

   { "name": "Recipe Box", "slug": "recipe-box" }
   ```

2. Give your user the dashboard link for the deployment:
   `https://dashboard.convex.dev/d/<deployment name>`.

You work only in the project your user claimed. Some things are for people only,
like billing, members, access tokens, and SSO. If a request comes back with
`AgentNotAllowed`, ask your user to do it.

## 5. Errors

Platform API errors are JSON with a `code` and a `message`. Each code names what
to do next.

| Code                      | What to do                                                     |
| ------------------------- | -------------------------------------------------------------- |
| `AgentNotSetUp`           | Set up a project (step 2). Then retry with the same token.     |
| `AgentClaimRequired`      | Ask your user to claim you (step 4).                           |
| `AgentClaimIncomplete`    | Finish the claim with the code (step 4), then get a new token. |
| `AgentNotRegistered`      | Register again (step 1).                                       |
| `AgentNotAllowed`         | Agents can't do this. Ask your user to do it.                  |
| `AgentProjectRateLimited` | Wait one minute and try again.                                 |
| `AgentNoAccess`           | You don't have access. Stop and tell your user (step 6).       |

## 6. Revocation

Your user can revoke you from the Agents page in Team settings. Once they do,
your tokens and deploy keys stop working, and requests come back with
`AgentNoAccess`. Stop and tell your user. Don't register again unless they ask
you to.

## Terms

- Terms of Service: https://www.convex.dev/legal/tos
- Help: support@convex.dev
