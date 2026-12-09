import { useState } from "react";
import Head from "next/head";
import { ConvexLogo } from "@common/elements/ConvexLogo";
import { copyTextToClipboard } from "@common/lib/utils";
import { Button } from "@ui/Button";
import { Callout } from "@ui/Callout";
import { cn } from "@ui/cn";
import { Combobox } from "@ui/Combobox";
import { Link } from "@ui/Link";
import { Loading } from "@ui/Loading";
import { Sheet } from "@ui/Sheet";
import { useLinkAgentClaim } from "api/agents";
import { useProfile } from "api/profile";
import { useTeams } from "api/teams";
import { useCreateTeamModalOpen } from "hooks/useCreateTeamModal";
import { ClaimAccount } from "./ClaimAccount";

export const CLAIM_TOKEN_COOKIE = "agent_claim_token";

function readClaimToken() {
  const value = document.cookie
    .split("; ")
    .find((c) => c.startsWith(`${CLAIM_TOKEN_COOKIE}=`))
    ?.slice(CLAIM_TOKEN_COOKIE.length + 1);
  return value ? decodeURIComponent(value) : "";
}

export function ClaimAgent() {
  const [token] = useState(readClaimToken);

  const { selectedTeamSlug, teams } = useTeams();
  const [, setCreateTeamOpen] = useCreateTeamModalOpen();
  const [teamSlug, setTeamSlug] = useState<string | null>(null);
  const team = teams?.find((t) => t.slug === (teamSlug ?? selectedTeamSlug));

  const profile = useProfile();
  const [name, setName] = useState("AI agent");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [userCode, setUserCode] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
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
        <div className="flex justify-center py-2">
          <Button
            variant="unstyled"
            title="Copy code"
            className={cn(
              "cursor-pointer rounded-lg border px-4 py-2 transition-colors focus-visible:border-border-selected focus-visible:outline-hidden",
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
            <span className="sr-only" aria-live="polite">
              {copied ? "Copied" : ""}
            </span>
          </Button>
        </div>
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
          <h3 className="leading-normal">
            <AgentNameInput value={name} onChange={setName} /> is requesting
            access to Convex
          </h3>
          {trimmedName === "" && (
            <p className="text-xs text-content-error" role="alert">
              Enter a name for this agent.
            </p>
          )}
          <p className="text-sm text-content-secondary">
            It can do most of what you can do in this team. It can't manage
            billing, members, access tokens, SSO, or a few other settings.
          </p>
        </div>
        {/* Combobox renders its label and button as siblings, so this keeps
            the page's gap from separating them. */}
        <div className="flex flex-col gap-1">
          {teams.length === 1 ? (
            <>
              <span className="text-sm font-semibold">Team</span>
              <span className="text-sm">{team?.name}</span>
            </>
          ) : (
            <Combobox
              label={<span className="font-semibold">Team</span>}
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
          {profile ? `Authorize as ${profile.email}` : "Authorize"}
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

const PLACEHOLDER = "Agent name";

/** The hidden copy of the value sizes the input to its contents. */
function AgentNameInput({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const invalid = value.trim() === "";
  return (
    <span
      className={cn(
        "inline-grid max-w-full rounded-md border align-baseline transition-colors",
        "bg-background-tertiary focus-within:border-border-selected hover:border-border-selected",
        invalid ? "border-content-error" : "border-transparent",
      )}
    >
      <span
        aria-hidden
        className="invisible col-start-1 row-start-1 truncate px-1.5 whitespace-pre"
      >
        {value || PLACEHOLDER}
      </span>
      <input
        aria-label="Agent name"
        placeholder={PLACEHOLDER}
        title="Rename this agent"
        size={1}
        maxLength={128}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={(e) => e.target.select()}
        className="col-start-1 row-start-1 min-w-0 bg-transparent px-1.5 outline-hidden placeholder:font-normal placeholder:text-content-tertiary"
      />
    </span>
  );
}
