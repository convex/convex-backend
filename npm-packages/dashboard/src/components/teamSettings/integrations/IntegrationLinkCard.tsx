import { MenuItem } from "@ui/Menu";
import { useCurrentTheme } from "@common/lib/useCurrentTheme";
import { useStartIntegrationAuthorization } from "api/integrationLinks";
import { TeamResponse } from "generatedApi";
import { useLaunchDarkly } from "hooks/useLaunchDarkly";
import Image from "next/image";
import { CatalogCard, CatalogMenu } from "./CatalogCard";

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
  },
  "daytona-staging": {
    name: "Daytona (Staging)",
    category: "Sandboxes",
    description: DAYTONA_DESCRIPTION,
    logo: DAYTONA_LOGO,
  },
} satisfies Record<
  string,
  {
    name: string;
    category: string;
    description: string;
    logo: { light: string; dark: string };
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
}: {
  slug: IntegrationLinkSlug;
  team: TeamResponse;
  canConnect: boolean;
}) {
  const { name, category, description, logo } = INTEGRATION_LINKS[slug];
  const currentTheme = useCurrentTheme();
  const startAuthorization = useStartIntegrationAuthorization(team, slug);
  return (
    <CatalogCard
      logo={
        <Image
          className="size-10 rounded-sm border"
          src={currentTheme === "dark" ? logo.dark : logo.light}
          width={40}
          height={40}
          alt={`${name} logo`}
        />
      }
      name={name}
      category={category}
      description={description}
      menu={
        <CatalogMenu name={name}>
          <MenuItem
            action={startAuthorization}
            disabled={!canConnect}
            tip={
              canConnect
                ? undefined
                : `Only team admins and members with integration access can connect ${name}.`
            }
            tipSide="left"
          >
            Connect {name}
          </MenuItem>
        </CatalogMenu>
      }
    />
  );
}
