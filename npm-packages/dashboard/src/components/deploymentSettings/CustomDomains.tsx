import { DotsVerticalIcon, PlusIcon } from "@radix-ui/react-icons";
import { Button } from "@ui/Button";
import { Combobox, Option } from "@ui/Combobox";
import { LocalDevCallout } from "@common/elements/LocalDevCallout";
import { Callout } from "@ui/Callout";
import { captureMessage } from "@sentry/nextjs";
import { Menu, MenuItem } from "@ui/Menu";
import { Modal } from "@ui/Modal";
import { cn } from "@ui/cn";
import { ConfirmationDialog } from "@ui/ConfirmationDialog";
import { TextInput } from "@ui/TextInput";
import { useFormik } from "formik";
import {
  useHasCustomRolePermission,
  useHasProjectAdminPermissions,
} from "api/roles";
import { useDeployments } from "api/deployments";
import { useCurrentProject } from "api/projects";
import { deploymentResource } from "lib/permissions";
import { useIsOperationAllowed } from "hooks/useDeploymentPermissions";
import { NoPermissionMessage } from "elements/NoPermissionMessage";
import {
  EmptyStateRow,
  SettingsSheet,
  TABLE_CELL,
  TABLE_HEADER_CELL,
} from "elements/SettingsSheet";
import { StatusDot } from "elements/StatusBadge";
import { permissionDeniedTip } from "elements/permissionDeniedTip";
import { Link } from "@ui/Link";
import { useState, useMemo, ReactNode } from "react";
import {
  PlatformDeploymentResponse,
  PlatformCustomDomainResponse,
  PlatformDeleteCustomDomainArgs,
} from "@convex-dev/platform/managementApi";
import { TeamResponse, TeamEntitlementsResponse } from "generatedApi";
import {
  useListVanityDomains,
  useCreateVanityDomain,
  useDeleteVanityDomain,
  useValidateVanityDomains,
} from "api/vanityDomains";
import { useDeploymentUrl } from "@common/lib/deploymentApi";
import { useQuery } from "convex/react";
import udfs from "@common/udfs";
import { useUpdateCanonicalUrl } from "hooks/deploymentApi";
import { useLaunchDarkly } from "hooks/useLaunchDarkly";
import { toast } from "@common/lib/utils";
import { Loading } from "@ui/Loading";
import { CopyButton } from "@common/elements/CopyButton";

const CLOUD_SUFFIX = ".convex.cloud";
const SITE_SUFFIX = ".convex.site";

// `*.<region>.convex.cloud` and `*.<region>.convex.site` are provisioned as a
// pair, so the site host is the cloud host with the suffix swapped.
export function defaultSiteUrl(deploymentUrl: string): string | null {
  const url = new URL(deploymentUrl);
  if (!url.hostname.endsWith(CLOUD_SUFFIX)) {
    return null;
  }
  url.hostname = `${url.hostname.slice(0, -CLOUD_SUFFIX.length)}${SITE_SUFFIX}`;
  return url.origin;
}

const VERIFICATION_DELAY_NOTE =
  "It may take up to 30 minutes to verify your domain and start serving traffic.";

type DomainDnsTarget = Partial<PlatformCustomDomainResponse> &
  Pick<PlatformCustomDomainResponse, "domain" | "deploymentName">;

function dnsRecords(vanityDomain: DomainDnsTarget) {
  return [
    { type: "CNAME", name: vanityDomain.domain, value: "convex.domains" },
    {
      type: "TXT",
      name: `_convex_domains.${vanityDomain.domain}`,
      value: vanityDomain.deploymentName,
    },
  ];
}

// Plain text so the instructions can be pasted into a chat, a ticket, or an
// agent prompt by someone who doesn't have access to the dashboard.
export function dnsInstructionsText(vanityDomain: DomainDnsTarget): string {
  return [
    `To verify the custom domain ${vanityDomain.domain}, set the following records on your DNS provider:`,
    ...dnsRecords(vanityDomain).map(
      (r) => `Type: ${r.type}\nName: ${r.name}\nValue: ${r.value}`,
    ),
    VERIFICATION_DELAY_NOTE,
  ].join("\n\n");
}

function withHost(label: string, url: string | null): string {
  return url === null ? label : `${label} (${new URL(url).host})`;
}

export function CustomDomains({
  team,
  deployment,
  entitlements,
}: {
  team: TeamResponse;
  deployment: PlatformDeploymentResponse;
  entitlements: TeamEntitlementsResponse;
}) {
  const hasEntitlement = entitlements.customDomainsEnabled ?? false;

  const vanityDomains = useListVanityDomains(
    hasEntitlement ? deployment.name : undefined,
  );

  const canViewData = useIsOperationAllowed("ViewData");

  return (
    <div className="flex flex-col gap-8">
      <CustomDomainsForm
        team={team}
        deployment={deployment}
        vanityDomains={vanityDomains}
        hasEntitlement={hasEntitlement}
      />

      {canViewData === false ? (
        <EnvironmentVariableOverridesSheet>
          <div className="px-6 py-10">
            <NoPermissionMessage
              message="You do not have permission to view environment variable overrides."
              missingPermission="deployment:data:view"
            />
          </div>
        </EnvironmentVariableOverridesSheet>
      ) : (
        <CanonicalDomainForm vanityDomains={vanityDomains} />
      )}
    </div>
  );
}

export function CustomDomainsForm({
  team,
  deployment,
  vanityDomains,
  hasEntitlement,
}: {
  team: TeamResponse;
  deployment: PlatformDeploymentResponse;
  vanityDomains: PlatformCustomDomainResponse[] | undefined;
  hasEntitlement: boolean;
}) {
  const hasAdminPermissions = useHasProjectAdminPermissions(
    deployment.projectId,
  );
  const project = useCurrentProject();
  const resource =
    project && deployment.kind === "cloud"
      ? deploymentResource(project, {
          id: deployment.id,
          deploymentType: deployment.deploymentType,
          creator: deployment.creator ?? null,
        })
      : undefined;
  // Built-in admin/developer members keep the historical prod-only
  // gate (developers can manage non-prod; admins anywhere). Custom-role
  // members start with no permissions, so the
  // `deployment:customDomain:create`/`delete` grants are required on
  // every deployment type — encoding that into `nonCustomRoleResult`
  // collapses both rules into the admin-or-custom check below.
  const isProd = deployment.deploymentType === "prod";
  const canCreateCustom = useHasCustomRolePermission(
    team.id,
    "deployment:customDomain:create",
    resource,
    !isProd,
  );
  const canDeleteCustom = useHasCustomRolePermission(
    team.id,
    "deployment:customDomain:delete",
    resource,
    !isProd,
  );

  const canCreate = hasAdminPermissions || canCreateCustom === true;
  const canDelete = hasAdminPermissions || canDeleteCustom === true;
  const hasEditAccess = hasEntitlement && canCreate;
  const defaultProdDeployment = useDeployments(
    deployment.projectId,
  ).deployments?.find(
    (d) => d.kind === "cloud" && d.deploymentType === "prod" && d.isDefault,
  );
  const isNonProd = deployment.deploymentType !== "prod";

  const [showAddDomain, setShowAddDomain] = useState(false);
  const addDomainDisabledTip = !hasEntitlement
    ? "Custom domains are only available on the Pro plan."
    : permissionDeniedTip(
        "You do not have permission to add custom domains.",
        "deployment:customDomain:create",
      );
  const addDomainButton = (
    <Button
      size="sm"
      className="w-fit shrink-0"
      icon={<PlusIcon />}
      disabled={!hasEditAccess}
      tip={hasEditAccess ? undefined : addDomainDisabledTip}
      onClick={() => setShowAddDomain(true)}
    >
      Add Domain
    </Button>
  );

  return (
    <SettingsSheet
      title="Custom Domains"
      description="Serve your Convex API and HTTP actions from your own domains."
      action={
        vanityDomains && vanityDomains.length > 0 ? addDomainButton : undefined
      }
    >
      {!hasEntitlement && (
        <div className="flex flex-col gap-2 border-b p-4">
          <Callout className="my-0">
            <div>
              Custom domains are{" "}
              <span className="font-semibold">
                only available on the Pro plan
              </span>
              .{" "}
              <Link href={`/t/${team.slug}/settings/billing`}>
                Upgrade to get access.
              </Link>
            </div>
          </Callout>
          <LocalDevCallout
            className="flex-col"
            tipText="Tip: Run this to enable custom domains locally:"
            command={`just big-brain-tool-dev entitlement grant add --team-entitlement custom_domains_enabled --team-id ${team.id} --reason "local" true --for-real && just big-brain-tool-dev entitlement grant add --team-entitlement max_custom_domains --team-id ${team.id} --reason "local" 100 --for-real`}
          />
        </div>
      )}
      {hasEntitlement && vanityDomains === undefined ? (
        <Loading fullHeight={false} className="m-3 h-10" />
      ) : vanityDomains && vanityDomains.length > 0 ? (
        <table className="w-full border-collapse">
          <thead>
            <tr className="border-b">
              <th className={cn(TABLE_HEADER_CELL, "w-full")}>Domain</th>
              <th className={TABLE_HEADER_CELL}>Destination</th>
              <th className={TABLE_HEADER_CELL}>Status</th>
              <th className={cn(TABLE_HEADER_CELL, "w-0")}>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {[...vanityDomains]
              .sort((a, b) => b.creationTime - a.creationTime)
              .map((domain) => (
                <VanityDomainRow
                  key={`${domain.requestDestination}-${domain.domain}`}
                  vanityDomain={domain}
                  canDelete={hasEntitlement && canDelete}
                  canValidate={hasEditAccess}
                />
              ))}
          </tbody>
        </table>
      ) : (
        <EmptyStateRow
          message="No custom domains have been added to this deployment."
          action={addDomainButton}
        />
      )}
      {showAddDomain && (
        <AddDomainModal
          deploymentName={deployment.name}
          deploymentUrl={
            deployment.kind === "cloud" ? deployment.deploymentUrl : null
          }
          onClose={() => setShowAddDomain(false)}
          nonProdCallout={
            isNonProd ? (
              <Callout variant="hint" className="my-0">
                <div>
                  You can add custom domains to this deployment, but you may be
                  looking to configure them on your production deployment
                  instead.{" "}
                  {defaultProdDeployment && project ? (
                    <Link
                      href={`/t/${team.slug}/${project.slug}/${defaultProdDeployment.name}/settings/custom-domains`}
                    >
                      Go to production custom domains.
                    </Link>
                  ) : null}
                </div>
              </Callout>
            ) : null
          }
        />
      )}
    </SettingsSheet>
  );
}

export function CanonicalDomainForm({
  vanityDomains,
}: {
  vanityDomains?: PlatformCustomDomainResponse[];
}) {
  const deploymentUrl = useDeploymentUrl();
  const siteUrl = defaultSiteUrl(deploymentUrl);
  const canonicalCloudUrl = useQuery(udfs.convexCloudUrl.default);
  const canonicalSiteUrl = useQuery(udfs.convexSiteUrl.default);

  return (
    <EnvironmentVariableOverridesSheet>
      <div className="flex flex-wrap gap-x-8 gap-y-3 p-4">
        <CanonicalUrlCombobox
          label={
            <span className="flex items-center gap-2">
              <code>process.env.CONVEX_CLOUD_URL</code>
            </span>
          }
          defaultUrl={{ kind: "default", url: deploymentUrl }}
          canonicalUrl={
            canonicalCloudUrl === undefined
              ? { kind: "loading" }
              : { kind: "loaded", url: canonicalCloudUrl }
          }
          vanityDomains={vanityDomains}
          requestDestination="convexCloud"
        />
        <CanonicalUrlCombobox
          label={
            <span className="flex flex-row items-center gap-1">
              <code>process.env.CONVEX_SITE_URL</code>
            </span>
          }
          defaultUrl={
            siteUrl === null
              ? { kind: "unknownDefault" }
              : { kind: "default", url: siteUrl }
          }
          canonicalUrl={
            canonicalSiteUrl === undefined
              ? { kind: "loading" }
              : { kind: "loaded", url: canonicalSiteUrl }
          }
          vanityDomains={vanityDomains}
          requestDestination="convexSite"
        />
      </div>
    </EnvironmentVariableOverridesSheet>
  );
}

export function EnvironmentVariableOverridesSheet({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <SettingsSheet
      title="Environment Variable Overrides"
      description="Point your system environment variables at a custom domain."
      descriptionTip={
        <>
          All internal references to <code>CONVEX_CLOUD_URL</code> and{" "}
          <code>CONVEX_SITE_URL</code> change to the URL you set. This can
          affect WebSocket and HTTP clients, storage URLs, and Convex Auth.
        </>
      }
    >
      {children}
    </SettingsSheet>
  );
}

type DefaultUrlOption =
  | {
      // The default url for this deployment, before any overrides were applied.
      kind: "default";
      url: string;
    }
  | {
      // In this case, we don't know what the default url should be.
      // In some cases the deployment doesn't expose its default url through an API.
      kind: "unknownDefault";
    };
type UrlOption =
  | {
      // Either a default url or a canonical url that has yet to be loaded
      // from the deployment. This should be a transient state.
      kind: "loading";
    }
  | DefaultUrlOption
  | {
      // The current canonical url for the deployment, which doesn't match the
      // default or any custom domains.
      // If you switch away from this URL, you probably won't be able to switch
      // back to it.
      kind: "disconnectedCanonical";
      url: string;
    }
  | {
      kind: "custom";
      url: string;
    };

type CanonicalUrl =
  | {
      kind: "loading";
    }
  | {
      kind: "loaded";
      url: string;
    };

export function CanonicalUrlCombobox({
  label,
  defaultUrl,
  canonicalUrl,
  vanityDomains,
  requestDestination,
}: {
  label: ReactNode;
  defaultUrl: DefaultUrlOption;
  canonicalUrl: CanonicalUrl;
  vanityDomains?: PlatformCustomDomainResponse[];
  requestDestination: "convexCloud" | "convexSite";
}) {
  const vanityDomainsForRequestDestination = useMemo(
    () =>
      vanityDomains?.filter(
        (v) => v.requestDestination === requestDestination,
      ) || [],
    [vanityDomains, requestDestination],
  );
  const canonicalIsKnownDefault =
    canonicalUrl.kind === "loaded" &&
    defaultUrl.kind === "default" &&
    canonicalUrl.url === defaultUrl.url;
  const canonicalIsCustom =
    canonicalUrl.kind === "loaded" &&
    vanityDomainsForRequestDestination.some(
      (v) => `https://${v.domain}` === canonicalUrl.url,
    );
  // If we don't know what the default should be, and we don't recognize the canonical URL,
  // assume that the canonical URL is the default.
  const canonicalIsUnknownDefault =
    canonicalUrl.kind === "loaded" &&
    defaultUrl.kind === "unknownDefault" &&
    !canonicalIsCustom;
  const canonicalIsDefault =
    canonicalIsKnownDefault || canonicalIsUnknownDefault;
  const effectiveDefaultUrl: UrlOption = useMemo(() => {
    if (canonicalIsUnknownDefault) {
      return { kind: "default", url: canonicalUrl.url };
    }
    return defaultUrl;
  }, [canonicalIsUnknownDefault, canonicalUrl, defaultUrl]);
  const canonicalUrlOption: UrlOption = useMemo(() => {
    if (canonicalUrl.kind === "loading") {
      return { kind: "loading" };
    }
    if (canonicalIsCustom) {
      return { kind: "custom", url: canonicalUrl.url };
    }
    if (canonicalIsDefault) {
      return { kind: "default", url: canonicalUrl.url };
    }
    return { kind: "disconnectedCanonical", url: canonicalUrl.url };
  }, [canonicalIsCustom, canonicalIsDefault, canonicalUrl]);
  const updateCanonicalUrl = useUpdateCanonicalUrl(requestDestination);
  const options: Option<UrlOption>[] = useMemo(
    () => [
      {
        label:
          effectiveDefaultUrl.kind === "default"
            ? `${effectiveDefaultUrl.url} (default)`
            : "default",
        value: effectiveDefaultUrl,
      },
      ...(canonicalUrlOption.kind === "disconnectedCanonical"
        ? [
            {
              label: `${canonicalUrlOption.url} (disconnected)`,
              value: canonicalUrlOption,
            },
          ]
        : []),
      ...vanityDomainsForRequestDestination.map((v) => ({
        label: `https://${v.domain}${
          v.verificationTime ? "" : " (unverified)"
        }`,
        value: { kind: "custom" as const, url: `https://${v.domain}` },
      })),
    ],
    [
      effectiveDefaultUrl,
      canonicalUrlOption,
      vanityDomainsForRequestDestination,
    ],
  );
  const disabled = options.length <= 1;

  if (canonicalUrlOption.kind === "loading") {
    return <Loading className="h-8 w-full" fullHeight={false} />;
  }

  return (
    <div className="flex flex-col gap-1">
      <Combobox
        label={label}
        labelHidden={false}
        disabled={disabled}
        buttonProps={{
          tip: disabled ? `Add a custom domain first` : undefined,
        }}
        buttonClasses="w-fit"
        optionsWidth="fit"
        options={options}
        selectedOption={canonicalUrlOption}
        setSelectedOption={async (value: UrlOption | null) => {
          if (value === null || value.kind === "loading") {
            captureMessage(
              "Unexpected value selected in CanonicalUrlCombobox",
              "error",
            );
            return;
          }
          await updateCanonicalUrl(
            value.kind === "default" || value.kind === "unknownDefault"
              ? null
              : value.url,
          );
        }}
        disableSearch
      />
    </div>
  );
}

function AddDomainModal({
  deploymentName,
  deploymentUrl,
  onClose,
  nonProdCallout,
}: {
  deploymentName: string;
  deploymentUrl: string | null;
  onClose: () => void;
  nonProdCallout: ReactNode;
}) {
  const createVanityDomain = useCreateVanityDomain(deploymentName);
  const [addedDomain, setAddedDomain] = useState<string | null>(null);
  const siteUrl = deploymentUrl === null ? null : defaultSiteUrl(deploymentUrl);
  const formState = useFormik<PlatformDeleteCustomDomainArgs>({
    validateOnChange: true,
    initialValues: {
      domain: "",
      requestDestination: "convexSite",
    },
    validate: (values: { domain?: string }) => {
      const errors: Partial<PlatformDeleteCustomDomainArgs> = {};
      if (
        !values.domain ||
        values.domain === "" ||
        !values.domain.includes(".")
      ) {
        errors.domain = "Enter a valid domain name";
      }
      return errors;
    },
    onSubmit: async (values: PlatformDeleteCustomDomainArgs) => {
      await createVanityDomain({
        domain: values.domain,
        requestDestination: values.requestDestination,
      });
      setAddedDomain(values.domain);
    },
  });

  if (addedDomain !== null) {
    return (
      <DnsInstructionsModal
        vanityDomain={{ domain: addedDomain, deploymentName }}
        canValidate
        onClose={onClose}
      />
    );
  }

  return (
    <Modal title="Add Custom Domain" onClose={onClose}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          formState.handleSubmit();
        }}
      >
        {nonProdCallout}
        <TextInput
          id="domain"
          label="Domain"
          placeholder="api.example.com"
          error={formState.errors.domain}
          onChange={formState.handleChange}
          value={formState.values.domain}
          autoFocus
        />
        <Combobox
          buttonClasses="w-full"
          optionsWidth="full"
          label="Request Destination"
          labelHidden={false}
          options={[
            {
              label: withHost("HTTP Actions", siteUrl),
              value: "convexSite",
            },
            {
              label: withHost("Convex API", deploymentUrl),
              value: "convexCloud",
            },
          ]}
          selectedOption={formState.values.requestDestination}
          setSelectedOption={async (
            value: "convexSite" | "convexCloud" | null,
          ) => {
            if (value === null) {
              return;
            }
            await formState.setFieldValue("requestDestination", value);
          }}
          disableSearch
        />
        <div className="flex justify-end gap-2">
          <Button variant="neutral" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            loading={formState.isSubmitting}
            disabled={!formState.isValid || formState.values.domain === ""}
          >
            Add Domain
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function VanityDomainRow({
  vanityDomain,
  canDelete,
  canValidate,
}: {
  vanityDomain: PlatformCustomDomainResponse;
  canDelete: boolean;
  canValidate: boolean;
}) {
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showDnsInstructions, setShowDnsInstructions] = useState(false);
  const isVerified = !!vanityDomain.verificationTime;
  const { validateCustomDomains } = useLaunchDarkly();
  const { isValidating, validate } = useValidateDomains(
    vanityDomain.deploymentName,
  );
  return (
    <tr className="border-b last:border-b-0">
      <td className={cn(TABLE_CELL, "truncate")}>{vanityDomain.domain}</td>
      <td className={cn(TABLE_CELL, "whitespace-nowrap")}>
        {vanityDomain.requestDestination === "convexCloud"
          ? "Convex API"
          : "HTTP Actions"}
      </td>
      <td className={TABLE_CELL}>
        {isVerified ? (
          <StatusDot
            label="Verified"
            tone="success"
            tip="This domain is verified and can receive traffic."
          />
        ) : (
          <StatusDot
            label="Pending"
            tone="warning"
            tip="Set the DNS records for this domain to verify it."
          />
        )}
      </td>
      <td className={cn(TABLE_CELL, "text-right")}>
        <Menu
          placement="bottom-end"
          buttonProps={{
            variant: "neutral",
            size: "xs",
            icon: <DotsVerticalIcon />,
            "aria-label": `${vanityDomain.domain} options`,
          }}
        >
          <MenuItem action={() => setShowDnsInstructions(true)}>
            View DNS instructions
          </MenuItem>
          {validateCustomDomains && !isVerified ? (
            <MenuItem
              disabled={!canValidate || isValidating}
              tip={canValidate ? undefined : validateDeniedTip()}
              action={validate}
            >
              Check now
            </MenuItem>
          ) : null}
          <MenuItem
            variant="danger"
            disabled={!canDelete}
            tip={
              canDelete
                ? undefined
                : permissionDeniedTip(
                    "You do not have permission to delete custom domains.",
                    "deployment:customDomain:delete",
                  )
            }
            action={() => setShowDeleteModal(true)}
          >
            Delete domain
          </MenuItem>
        </Menu>
        {showDeleteModal && (
          <DeleteDomainModal
            onClose={() => setShowDeleteModal(false)}
            domain={vanityDomain}
          />
        )}
        {showDnsInstructions && (
          <DnsInstructionsModal
            vanityDomain={vanityDomain}
            isVerified={isVerified}
            canValidate={canValidate}
            onClose={() => setShowDnsInstructions(false)}
          />
        )}
      </td>
    </tr>
  );
}

function DnsInstructionsModal({
  vanityDomain,
  isVerified = false,
  canValidate,
  onClose,
}: {
  vanityDomain: DomainDnsTarget;
  isVerified?: boolean;
  canValidate: boolean;
  onClose: () => void;
}) {
  const { validateCustomDomains } = useLaunchDarkly();
  return (
    <Modal
      title="DNS Instructions"
      description={
        <>
          Set these records for{" "}
          <span className="font-semibold">{vanityDomain.domain}</span> with your
          DNS provider. {VERIFICATION_DELAY_NOTE}
        </>
      }
      onClose={onClose}
      size="md"
    >
      <div className="flex flex-col gap-4 pt-3">
        <DnsRecordsTable vanityDomain={vanityDomain} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CopyButton
            text={dnsInstructionsText(vanityDomain)}
            label="Copy instructions"
          />
          <div className="flex items-center gap-2">
            {validateCustomDomains && !isVerified && (
              <ValidateDomainsButton
                deploymentName={vanityDomain.deploymentName}
                disabled={!canValidate}
              />
            )}
            <Button onClick={onClose}>Done</Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

function DnsRecordsTable({ vanityDomain }: { vanityDomain: DomainDnsTarget }) {
  return (
    <div className="overflow-x-auto rounded-lg border">
      <table className="w-full text-left">
        <thead className="border-b bg-background-tertiary text-xs text-content-primary">
          <tr>
            <th scope="col" className="px-3 py-2">
              Type
            </th>
            <th scope="col" className="px-3 py-2">
              Name
            </th>
            <th scope="col" className="px-3 py-2">
              Value
            </th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {dnsRecords(vanityDomain).map((record) => (
            <tr key={record.type}>
              <td className="px-3 py-2">
                <code className="text-sm">{record.type}</code>
              </td>
              <td className="px-3 py-2">
                <code className="text-sm break-all">{record.name}</code>
              </td>
              <td className="px-3 py-2">
                <code className="text-sm break-all">{record.value}</code>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ValidateDomainsButton({
  deploymentName,
  disabled,
}: {
  deploymentName: string;
  disabled: boolean;
}) {
  const { isValidating, validate } = useValidateDomains(deploymentName);
  return (
    <Button
      type="button"
      variant="neutral"
      size="sm"
      disabled={disabled}
      tip={disabled ? validateDeniedTip() : undefined}
      loading={isValidating}
      onClick={validate}
    >
      Check now
    </Button>
  );
}

function useValidateDomains(deploymentName: string) {
  const validateVanityDomains = useValidateVanityDomains(deploymentName);
  const [isValidating, setIsValidating] = useState(false);
  const validate = async () => {
    setIsValidating(true);
    try {
      await validateVanityDomains();
    } catch (e) {
      const error = e as { code?: string; message?: string };
      toast(
        "error",
        error.code === "TooManyRequests"
          ? "Too many validation attempts. Try again in a few minutes."
          : (error.message ?? "Failed to validate custom domains."),
      );
    } finally {
      setIsValidating(false);
    }
  };
  return { isValidating, validate };
}

function validateDeniedTip() {
  return permissionDeniedTip(
    "You do not have permission to validate custom domains.",
    "deployment:customDomain:create",
  );
}

function DeleteDomainModal({
  domain,
  onClose,
}: {
  domain: PlatformCustomDomainResponse;
  onClose: () => void;
}) {
  const deleteVanityDomain = useDeleteVanityDomain(domain.deploymentName);
  const handleDelete = async () => {
    await deleteVanityDomain({
      domain: domain.domain,
      requestDestination: domain.requestDestination,
    });
  };

  return (
    <ConfirmationDialog
      onClose={onClose}
      onConfirm={handleDelete}
      confirmText="Delete"
      dialogTitle="Delete Custom Domain"
      variant="danger"
      dialogBody={
        <>
          Are you sure you want to delete the custom domain{" "}
          <span className="font-semibold">{domain.domain}</span>?
        </>
      }
    />
  );
}
