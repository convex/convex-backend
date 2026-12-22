# Manual Testing Guide - Convex AI Files

Most smoke scenarios are now covered by automated tests:

- unit tests in `config.test.ts` and `index.test.ts`
- temp-dir integration tests in `integration.test.ts`
- command tests in `aiFiles.test.ts` (the retirement notice, and `ai-files`
  being hidden from `npx convex --help`)

The integration suite covers install, update, status, remove flows, functions
directory overrides, nested-directory detection, AGENTS.md / CLAUDE.md
preservation, and legacy cursor rules cleanup. `index.test.ts` covers removing
the `guidelines.md` and the agent skills older versions installed (keeping a
locally modified `guidelines.md`).

`ai-files install` and `update` never run `npx skills add`. They run
`npx skills remove` only for a project that has `agentSkillsSha` set in
`convex/_generated/ai/ai-files.state.json` or a `skills-lock.json` entry from
`convex/agent-skills` (or `get-convex/agent-skills`, its earlier name).

Only the scenarios below remain manual because they depend on real
environment/agent tooling and the live `skills` CLI behavior.

---

## Local version API override

When testing unreleased changes to `version.convex.dev`, point the CLI at a
local stub or local version service with:

`CONVEX_VERSION_API_ORIGIN=http://127.0.0.1:3212`

Example:

`CONVEX_VERSION_API_ORIGIN=http://127.0.0.1:3212 npx convex ai-files remove`

This is useful during rollout windows when the local CLI expects a newer
`/v1/agent_skills` response shape than the deployed service currently serves.

---

## Manual Test 1 - Update removes skills an older version installed

**Scenario:** verify `npx convex ai-files update` removes real Convex skills
from agent-native locations and leaves other skills alone.

Suggested flow in a fresh temp project:

1. Install a non-Convex skill and the Convex skills the way older versions did:
   `npx skills add vercel-labs/agent-skills --skill web-design-guidelines --agent codex --yes`
   `npx skills add convex/agent-skills --yes --copy --agent claude-code --agent codex`
2. Run `npx convex ai-files status`
3. Run `npx convex ai-files update`
4. Run `npx skills ls --json`
5. Run `npx convex ai-files update` again

Expected result:

- `status` lists the Convex agent skills as something `ai-files update` removes
- after `update`, the Convex skills are gone from `.agents/skills/` and
  `.claude/skills/`, and `web-design-guidelines` is still present
- `agentSkillsSha` is `null` in `convex/_generated/ai/ai-files.state.json`
- the second `update` doesn't run `npx skills`

**Why manual:** these paths and symlink behaviors are environment-dependent and
are mocked in automated tests.

---

## Manual Test 2 - Pre-existing non-Convex skills survive remove

**Scenario:** verify `npx convex ai-files remove` does not delete a user skill
that was installed from another source.

Suggested flow in a fresh temp project:

1. Install a non-Convex skill first, for example:
   `npx skills add vercel-labs/agent-skills --skill web-design-guidelines --agent codex --yes`
2. Install the Convex skills:
   `npx skills add convex/agent-skills --yes --copy --agent codex`
3. Run `npx convex ai-files remove`
4. Run `npx skills ls --json`

Expected result:

- `web-design-guidelines` is still present
- the Convex-managed skills are removed

**Why manual:** this exercises the real on-disk interaction between `skills add`
and `skills remove`.

---

## Manual Test 3 - Remove uses the canonical version catalog

**Scenario:** verify `npx convex ai-files remove` ignores local tracked skill
state and instead removes every skill name returned by
`https://version.convex.dev/v1/agent_skills`, including deleted ones.

Suggested flow in a fresh temp project:

1. Install a non-Convex skill and a couple of Convex skills, for example:
   `npx skills add vercel-labs/agent-skills --skill web-design-guidelines --agent codex --yes`
   `npx skills add convex/agent-skills --skill convex-quickstart --agent codex --yes`
2. Write any `convex/_generated/ai/ai-files.state.json` you like, including junk
   fields from older CLIs if you want.
3. Run `npx convex ai-files remove`
4. Run `npx skills ls --json`

Expected result:

- `remove` succeeds without consulting local tracked skill names
- `web-design-guidelines` is still present
- Convex skills returned by the canonical catalog are removed
- remove still succeeds if the catalog includes a deleted skill name that is not
  installed locally

**Why manual:** this verifies the new canonical source of truth and confirms
that `npx skills remove` is idempotent for missing skills.
