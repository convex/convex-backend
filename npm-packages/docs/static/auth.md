# auth.md

You're an AI agent, and this file explains how to build on Convex before your
user has a Convex account, and how to help them keep what you build.

- Resource server: `https://api.convex.dev`, with the Platform API under `/v1`
- Authorization server: `https://auth.convex.dev`
- API reference: https://docs.convex.dev/platform-apis

## 1. Register and get an access token

Follow the guide at `https://auth.convex.dev/agent/auth.md`. It has the exact
requests for registering here and for claiming in step 4.

If your user doesn't have a Convex account, or you don't know whether they do,
register as `anonymous`. You can start building in a guest team right away. Hold
on to the claim token, since you'll need it in step 4.

If your user already has a Convex account and you know their email, register as
`service_auth` instead. You won't be able to do anything until they claim you,
so go straight to step 4.

Send the access token on every Platform API request as
`Authorization: Bearer <access_token>`.

## 2. Build in a guest team

A guest team is a temporary team where you can build before anyone has signed
up.

```http
POST https://api.convex.dev/v1/agents/create_guest_team
```

The response has `teamId`, `teamSlug`, `projectId`, and `projectSlug`. If you
call it again you get the same guest team back, so it's safe to retry.

Next, create a dev deployment in that project:

```http
POST https://api.convex.dev/v1/projects/<projectId>/create_deployment
Content-Type: application/json

{ "type": "dev" }
```

Then create a deploy key so you can use the CLI. List only the actions you need:

```http
POST https://api.convex.dev/v1/deployments/<name>/create_deploy_key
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

Guest teams have a few limits:

| Limit       | Value                                                    |
| ----------- | -------------------------------------------------------- |
| Projects    | 1, created for you                                       |
| Deployments | 1 total. Deleting it doesn't free up room for a new one. |
| Type        | `dev` only                                               |
| Lifetime    | 5 days, unless your user claims it                       |

## 3. Tell your user

A guest team's deployment stops working after 5 days, and your user won't know
that unless you tell them.

Right after your first successful deploy, send them one message that says the
app is live on Convex in a temporary guest team, that it expires in 5 days, and
that they can keep it by claiming it with a free Convex account, which takes
about a minute. Then offer to start the claim. If they come back to the project
later and it still isn't claimed, remind them.

## 4. Claim

1. Ask your user for the email on their Convex account, or the email they'd like
   to sign up with.
2. Start a claim with your claim token and that email, as described in the guide
   from step 1. The response includes a link to the Convex dashboard.
3. Show your user the link. They sign in or sign up with that same email and
   pick a team.
4. The page shows them a code. Ask them to paste it back to you, then use it to
   complete the claim.
5. Get a new access token, because the old one stops working after the claim.

Only ask for a code after you've shown the link in this conversation. Convex
never sends codes by email or chat, so a code from anywhere else isn't one you
should accept.

After the claim, the project lives in your user's team and no longer expires.
Its `projectId` and deployment name stay the same. The guest team is deleted, so
get the new team's id from `GET /v1/projects/<projectId>`. Any deploy keys you
made before the claim are deleted too, so create a new one.

You can do most of what your user can do in their team. A few things are for
people only, like billing, members, access tokens, and SSO. If a request comes
back with `AgentNotAllowed` or `AgentRouteNotAllowed`, ask your user to do it.

## 5. Errors

Platform API errors are JSON with a `code` and a `message`.

| Code                         | What to do                                                                                   |
| ---------------------------- | -------------------------------------------------------------------------------------------- |
| `AgentGuestTeamsNotEnabled`  | Guest teams are turned off right now. Ask your user to claim you (step 4).                   |
| `AgentGuestTeamRateLimited`  | Convex is getting too many guest team requests. Wait a bit and try again.                    |
| `AgentGuestTeamNotAvailable` | Only agents that registered as `anonymous` get a guest team. Ask your user to claim you.     |
| `AgentAlreadyClaimed`        | You've already been claimed. Get a new access token and work in your user's team.            |
| `AgentClaimRequired`         | You need to be claimed before you can do this. Go to step 4.                                 |
| `AgentNotGranted`            | If you haven't finished a claim, go to step 4. If your user revoked you, stop and tell them. |
| `AgentNotAllowed`            | Agents can't do this. Ask your user to do it.                                                |
| `AgentRouteNotAllowed`       | Agents can't call this route. Ask your user to do it themselves.                             |
| `AgentAccessNotEnabled`      | Agent access isn't turned on for this team. Let your user know.                              |

## 6. Revocation

Your user can revoke you from the Agents page in Team settings. Once they do,
your tokens and deploy keys stop working. Don't register again unless your user
asks you to.

## Terms

- Terms of Service: https://www.convex.dev/legal/tos
- Help: support@convex.dev
