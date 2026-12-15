import type { SsoConnectionResponse, SsoDomainState } from "generatedApi";
import { StatusBadge, StatusDot } from "elements/StatusBadge";

export function DomainStatusBadge({ state }: { state: SsoDomainState }) {
  if (state === "verified" || state === "legacyVerified") {
    return (
      <StatusDot
        label="Verified"
        tone="success"
        tip="This domain has been verified and may be used with SSO and Directory Sync."
      />
    );
  }
  if (state === "pending") {
    return (
      <StatusDot
        label="Pending"
        tone="warning"
        tip="This domain has not yet completed verification. Check its status with “Add a domain”."
      />
    );
  }
  return (
    <StatusDot
      label="Failed"
      tone="error"
      tip="Verification failed for this domain. Check its status with “Add a domain”."
    />
  );
}

// WorkOS keeps a connection around in a draft/inactive state until the IdP
// side is finished, so `active` is what decides whether members can log in
// through it; `state` only explains why it isn't active yet.
export function ConnectionStatusBadge({
  connection,
}: {
  connection: SsoConnectionResponse;
}) {
  return connection.active ? (
    <StatusBadge
      label="Active"
      tone="success"
      tip="Team members can log in through this identity provider."
    />
  ) : (
    <StatusBadge
      label="Inactive"
      tone="warning"
      tip={`This connection is not active yet (${connection.state}). Finish configuring it with your identity provider.`}
    />
  );
}

export function DirectoryStatusBadge({ state }: { state: string }) {
  switch (state) {
    case "linked":
      return (
        <StatusBadge
          label="Linked"
          tone="success"
          tip="Your identity provider is provisioning team members through this directory."
        />
      );
    case "invalid_credentials":
      return (
        <StatusBadge
          label="Invalid credentials"
          tone="error"
          tip="Your identity provider rejected the directory credentials. Reconnect the directory to resume provisioning."
        />
      );
    default:
      return (
        <StatusBadge
          label="Unlinked"
          tone="warning"
          tip="This directory is not connected to your identity provider yet."
        />
      );
  }
}
