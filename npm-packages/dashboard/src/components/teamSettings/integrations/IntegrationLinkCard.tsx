import { Callout } from "@ui/Callout";
import { ConfirmationDialog } from "@ui/ConfirmationDialog";
import { MenuItem } from "@ui/Menu";
import { Modal } from "@ui/Modal";
import { formatDate } from "@common/lib/format";
import { useCurrentTheme } from "@common/lib/useCurrentTheme";
import {
  useStartIntegrationAuthorization,
  useTeamIntegrationLinks,
  useUnlinkIntegration,
} from "api/integrationLinks";
import { IntegrationLinkResponse, TeamResponse } from "generatedApi";
import { useLaunchDarkly } from "hooks/useLaunchDarkly";
import Image from "next/image";
import { useState } from "react";
import { CatalogCard, CatalogMenu, CatalogStatus } from "./CatalogCard";

const DAYTONA_DESCRIPTION = "Create and manage isolated Daytona sandboxes.";
const DAYTONA_LOGO = {
  light: "/daytona-light.svg",
  dark: "/daytona-dark.svg",
};

export const INTEGRATION_LINKS = {
  daytona: {
    name: "Daytona",
    category: "Sandboxes",
    description: DAYTONA_DESCRIPTION,
    logo: DAYTONA_LOGO,
    accountLabel: "Organization",
  },
  "daytona-staging": {
    name: "Daytona (Staging)",
    category: "Sandboxes",
    description: DAYTONA_DESCRIPTION,
    logo: DAYTONA_LOGO,
    accountLabel: "Organization",
  },
} satisfies Record<
  string,
  {
    name: string;
    category: string;
    description: string;
    logo: { light: string; dark: string };
    accountLabel: string;
  }
>;

export type IntegrationLinkSlug = keyof typeof INTEGRATION_LINKS;

export function isIntegrationLinkSlug(
  value: string,
): value is IntegrationLinkSlug {
  return Object.hasOwn(INTEGRATION_LINKS, value);
}

export function useEnabledIntegrationLinks(): IntegrationLinkSlug[] {
  const { enableIntegrationLinks } = useLaunchDarkly();
  const enabled = enableIntegrationLinks?.enabled_integrations;
  if (!Array.isArray(enabled)) {
    return [];
  }
  return (Object.keys(INTEGRATION_LINKS) as IntegrationLinkSlug[]).filter(
    (slug) => enabled.includes(slug),
  );
}

export function IntegrationLinkCard({
  slug,
  team,
  canConnect,
  canDisconnect,
}: {
  slug: IntegrationLinkSlug;
  team: TeamResponse;
  canConnect: boolean;
  canDisconnect: boolean;
}) {
  const { name, category, description } = INTEGRATION_LINKS[slug];
  const startAuthorization = useStartIntegrationAuthorization(team, slug);
  const unlink = useUnlinkIntegration(team.id, slug, name);
  const links = useTeamIntegrationLinks(team.id);
  const link =
    links?.find(
      (l) =>
        l.integration === slug &&
        (l.status === "active" || l.status === "unlinkPending"),
    ) ?? null;
  const [showDetails, setShowDetails] = useState(false);
  const [showDisconnectDialog, setShowDisconnectDialog] = useState(false);
  const active = link?.status === "active";

  return (
    <>
      <CatalogCard
        logo={<IntegrationLinkLogo slug={slug} />}
        name={name}
        category={category}
        description={description}
        menu={
          <CatalogMenu name={name}>
            {link ? (
              <MenuItem action={() => setShowDetails(true)}>
                View details
              </MenuItem>
            ) : (
              <MenuItem
                action={startAuthorization}
                disabled={!canConnect || links === undefined}
                tip={canConnect ? undefined : managePermissionTip(name)}
                tipSide="left"
              >
                Connect {name}
              </MenuItem>
            )}
            {link ? (
              <MenuItem
                variant="danger"
                action={() => setShowDisconnectDialog(true)}
                disabled={!canDisconnect || !active}
                tip={
                  !canDisconnect
                    ? managePermissionTip(name)
                    : !active
                      ? `${name} is being disconnected.`
                      : undefined
                }
                tipSide="left"
              >
                Disconnect
              </MenuItem>
            ) : null}
          </CatalogMenu>
        }
        footer={
          link ? (
            <CatalogStatus dot={active ? "bg-util-success" : "bg-util-warning"}>
              {active ? "Connected to " : "Disconnecting from "}
              <span className="font-semibold text-content-primary">
                {link.accountName}
              </span>
            </CatalogStatus>
          ) : undefined
        }
      />
      {showDetails && link && (
        <Modal
          size="md"
          title={
            <span className="flex items-center gap-2">
              <IntegrationLinkLogo slug={slug} small />
              {name}
            </span>
          }
          onClose={() => setShowDetails(false)}
        >
          <IntegrationLinkDetails slug={slug} link={link} />
        </Modal>
      )}
      {showDisconnectDialog && link && (
        <ConfirmationDialog
          onClose={() => setShowDisconnectDialog(false)}
          onConfirm={async () => {
            await unlink();
          }}
          confirmText="Disconnect"
          dialogTitle={`Disconnect ${name}`}
          dialogBody={
            <p className="text-sm">
              Deployments in this team will no longer have access to the
              integration.
            </p>
          }
        />
      )}
    </>
  );
}

function managePermissionTip(name: string) {
  return `Only team admins and members with integration access can manage ${name}.`;
}

function IntegrationLinkLogo({
  slug,
  small = false,
}: {
  slug: IntegrationLinkSlug;
  small?: boolean;
}) {
  const { name, logo } = INTEGRATION_LINKS[slug];
  const currentTheme = useCurrentTheme();
  const size = small ? 20 : 40;
  return (
    <Image
      className={`${small ? "size-5" : "size-10"} rounded-sm border`}
      src={currentTheme === "dark" ? logo.dark : logo.light}
      width={size}
      height={size}
      alt={`${name} logo`}
    />
  );
}

function IntegrationLinkDetails({
  slug,
  link,
}: {
  slug: IntegrationLinkSlug;
  link: IntegrationLinkResponse;
}) {
  const { name, accountLabel } = INTEGRATION_LINKS[slug];
  const active = link.status === "active";
  return (
    <div className="flex flex-col gap-4 text-sm">
      <p className="text-content-secondary">
        Deployments in this team can use {name}.
      </p>
      {!active && (
        <Callout className="mt-0">{name} is being disconnected.</Callout>
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
        <dt className="text-content-secondary">Status</dt>
        <dd>{active ? "Connected" : "Disconnecting"}</dd>
        <dt className="text-content-secondary">{accountLabel}</dt>
        <dd className="truncate" title={link.accountId}>
          {link.accountName}
        </dd>
        <dt className="text-content-secondary">Connected</dt>
        <dd>{formatDate(new Date(link.connectedTime))}</dd>
      </dl>
    </div>
  );
}
