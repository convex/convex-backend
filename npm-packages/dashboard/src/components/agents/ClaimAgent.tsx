import { useState } from "react";
import { CheckIcon, CopyIcon } from "@radix-ui/react-icons";
import Head from "next/head";
import { useRouter } from "next/router";
import { ConvexLogo } from "@common/elements/ConvexLogo";
import { copyTextToClipboard } from "@common/lib/utils";
import { Button } from "@ui/Button";
import { Callout } from "@ui/Callout";
import { cn } from "@ui/cn";
import { Combobox } from "@ui/Combobox";
import { Link } from "@ui/Link";
import { Loading } from "@ui/Loading";
import { Sheet } from "@ui/Sheet";
import { TextInput } from "@ui/TextInput";
import { useLinkAgentClaim } from "api/agents";
import { useProfile } from "api/profile";
import { useProjectById } from "api/projects";
import { useTeams } from "api/teams";
import { useCreateTeamModalOpen } from "hooks/useCreateTeamModal";
import type { MovedProjectResponse } from "generatedApi";
import { ClaimAccount } from "./ClaimAccount";

export const CLAIM_TOKEN_COOKIE = "agent_claim_token";

function readClaimToken() {
  const value = document.cookie
    .split("; ")
    .find((c) => c.startsWith(`${CLAIM_TOKEN_COOKIE}=`))
    ?.slice(CLAIM_TOKEN_COOKIE.length + 1);
  return value ? decodeURIComponent(value) : "";
}

const MAX_AGENT_NAME_LENGTH = 128;

/** The claim link's `name` query parameter, which the agent sets. */
function useSuggestedName() {
  const { query } = useRouter();
  return typeof query.name === "string"
    ? query.name.trim().slice(0, MAX_AGENT_NAME_LENGTH)
    : "";
}

export function ClaimAgent() {
  const [token] = useState(readClaimToken);
  const suggestedName = useSuggestedName();

  const { selectedTeamSlug, teams } = useTeams();
  const [, setCreateTeamOpen] = useCreateTeamModalOpen();
  const [teamSlug, setTeamSlug] = useState<string | null>(null);
  const team = teams?.find((t) => t.slug === (teamSlug ?? selectedTeamSlug));

  const profile = useProfile();
  const [name, setName] = useState(suggestedName);
  const [nameTouched, setNameTouched] = useState(false);
  const [movedProject, setMovedProject] = useState<MovedProjectResponse | null>(
    null,
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [userCode, setUserCode] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const { project: currentProject, error: projectError } = useProjectById(
    movedProject?.id,
  );
  const latestProject = (!projectError && currentProject) || movedProject;
  const linkClaim = useLinkAgentClaim(team?.id);

  const trimmedName = name.trim();

  const submit = async () => {
    if (!token || !team) {
      return;
    }
    setIsSubmitting(true);
    setSubmitError(null);
    try {
      const response = await linkClaim({
        claimAttemptToken: token,
        name: trimmedName,
      });
      setUserCode(response.userCode);
      setMovedProject(response.movedProject ?? null);
      document.cookie = `${CLAIM_TOKEN_COOKIE}=; Path=/agents/claim; Max-Age=0`;
    } catch (e) {
      setSubmitError(
        (e as { message?: string }).message ?? "Failed to connect the agent.",
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  let content;
  if (userCode !== null) {
    content = (
      <>
        <h3>Almost done</h3>
        <p className="text-sm">
          Give this code to your agent to finish connecting it. Once you've
          copied it, you can close this page.
        </p>
        <Callout variant="instructions" className="mt-0 max-w-none">
          Only give this code to an agent you started yourself. Convex never
          asks for it by email, chat, or on another website.
        </Callout>
        <Button
          variant="unstyled"
          tip={copied ? "Copied" : "Copy code"}
          className={cn(
            "relative mx-auto my-2 block w-fit cursor-pointer rounded-lg border px-12 py-3 transition-colors focus-visible:border-border-selected focus-visible:outline-hidden",
            copied
              ? "bg-background-success text-content-success"
              : "bg-background-tertiary hover:border-border-selected",
          )}
          onClick={async () => {
            await copyTextToClipboard(userCode);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          }}
        >
          <code
            // eslint-disable-next-line no-restricted-syntax -- the code is meant to be read aloud or retyped
            className="font-mono text-3xl font-semibold tracking-widest"
          >
            {userCode}
          </code>
          <span
            aria-hidden
            className="absolute top-2 right-2 text-content-secondary"
          >
            {copied ? <CheckIcon /> : <CopyIcon />}
          </span>
          <span className="sr-only" aria-live="polite">
            {copied ? "Copied" : ""}
          </span>
        </Button>
        {team && latestProject && (
          <p className="text-sm">
            <Link href={`/t/${team.slug}/${latestProject.slug}`}>
              {latestProject.name}
            </Link>{" "}
            is now in {team.name}.
          </p>
        )}
        {team && (
          <p className="text-sm text-content-secondary">
            You can review or revoke this agent's access anytime in{" "}
            <Link href={`/t/${team.slug}/settings/agents`}>
              {team.name}'s agent settings
            </Link>
            .
          </p>
        )}
      </>
    );
  } else if (!token) {
    content = (
      <>
        <h3>Connect an AI agent</h3>
        <Callout variant="error" className="mt-0 max-w-none">
          This link is missing its claim token. Ask your agent to start
          connecting to Convex again, and open the new link it gives you.
        </Callout>
      </>
    );
  } else if (!teams) {
    content = <Loading className="h-48" fullHeight={false} />;
  } else if (teams.length === 0) {
    content = (
      <>
        <h3>Connect an AI agent</h3>
        <p className="text-sm">
          You need a team before you can authorize an agent.
        </p>
        <Button
          onClick={() => setCreateTeamOpen(true)}
          className="w-full justify-center"
        >
          Create a team
        </Button>
      </>
    );
  } else {
    content = (
      <>
        <div className="flex flex-col gap-1">
          <h3>Claim your agent's Convex project</h3>
          <p className="text-sm text-content-secondary">
            Your agent created a Convex project before it had an account.
            Claiming it moves that project into the team you choose. Your agent
            can keep building in that project, but it can't manage your team,
            billing, or other projects.
          </p>
        </div>
        <TextInput
          id="agentName"
          label="Agent name"
          placeholder="Agent name"
          maxLength={MAX_AGENT_NAME_LENGTH}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => setNameTouched(true)}
          description={
            suggestedName
              ? "Your agent suggested this name. Change it to one you'll recognize in your team's agent settings."
              : "Pick a name you'll recognize in your team's agent settings."
          }
          error={
            nameTouched && trimmedName === ""
              ? "Enter a name for this agent."
              : undefined
          }
        />
        {/* Combobox renders its label and button as siblings, so this keeps
            the page's gap from separating them. */}
        <div className="flex flex-col gap-1">
          {teams.length === 1 ? (
            <>
              <span className="text-sm">Team</span>
              <span className="text-sm">{team?.name}</span>
            </>
          ) : (
            <Combobox
              label="Team"
              labelHidden={false}
              buttonClasses="w-full"
              options={teams.map((t) => ({ label: t.name, value: t.slug }))}
              selectedOption={team?.slug}
              setSelectedOption={setTeamSlug}
            />
          )}
        </div>
        {submitError && (
          <Callout variant="error" className="mt-0 max-w-none">
            {submitError}
          </Callout>
        )}
        <Button
          onClick={submit}
          loading={isSubmitting}
          disabled={!team || trimmedName === ""}
          className="w-full justify-center"
        >
          {profile ? `Claim as ${profile.email}` : "Claim"}
        </Button>
      </>
    );
  }

  return (
    <div className="scrollbar h-full overflow-y-auto bg-background-brand">
      <Head>
        <title>Connect an AI agent | Convex Dashboard</title>
      </Head>
      <div className="flex flex-col items-center gap-4 px-4 py-12">
        <div className="flex w-full max-w-xl flex-wrap items-center justify-between gap-4">
          <ConvexLogo />
          <ClaimAccount />
        </div>
        <Sheet className="flex w-full max-w-xl flex-col gap-4">{content}</Sheet>
      </div>
    </div>
  );
}
