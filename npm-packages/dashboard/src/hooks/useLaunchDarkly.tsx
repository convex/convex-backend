import { LDMultiKindContext, LDReactContext } from "@launchdarkly/react-sdk";
import kebabCase from "lodash/kebabCase";
import { useContext, useEffect, useMemo, useState } from "react";
import { createGlobalState } from "react-use";

export const flagDefaults: {
  commandPaletteDeleteProjects: boolean;
  deploymentBackupSchedule: boolean;
  deploymentCloudBackups: boolean;
  enableNewDashboardVersionNotification: boolean;
  connectionStateCheckIntervalMs: number;
  ephemeralZipExportToken: boolean;
  dashboardShowCashUsage: boolean;
  environmentVariableSecrets: boolean;
  preAuthorizeStarterPlan: boolean;
  preAuthorizeProPlan: boolean;
  preAuthorizePaymentMethodChange: boolean;
  teamIntegrationsPage: boolean;
  deploymentRecovery: boolean;
  selfServiceTaxId: boolean;
  agentsPage: boolean;
  fastClearTable: boolean;
  usageFunctionBreakdownInMetrics: boolean;
  usageHideFunctionBreakdown: boolean;
  usageDailySpendChart: boolean;
  usageCsvExport: boolean;
  enableIntegrationLinks: { enabled_integrations: string[] };
  validateCustomDomains: boolean;
  activeSubscriptions: boolean;
} = {
  commandPaletteDeleteProjects: false,
  deploymentBackupSchedule: false,
  deploymentCloudBackups: false,
  enableNewDashboardVersionNotification: false,
  connectionStateCheckIntervalMs: 2500,
  ephemeralZipExportToken: false,
  dashboardShowCashUsage: false,
  environmentVariableSecrets: false,
  preAuthorizeStarterPlan: false,
  preAuthorizeProPlan: false,
  preAuthorizePaymentMethodChange: false,
  teamIntegrationsPage: false,
  deploymentRecovery: false,
  selfServiceTaxId: false,
  agentsPage: false,
  fastClearTable: false,
  usageFunctionBreakdownInMetrics: false,
  usageHideFunctionBreakdown: false,
  usageDailySpendChart: false,
  usageCsvExport: false,
  enableIntegrationLinks: { enabled_integrations: [] },
  validateCustomDomains: false,
  activeSubscriptions: false,
};

// useLaunchDarkly is a thin wrapper on LaunchDarkly's react sdk which adds manual to flag keys.
// At some point, we can generate this file.
export function useLaunchDarkly(): typeof flagDefaults {
  // Null outside the provider, such as on unauthenticated pages.
  const ld = useContext(LDReactContext);
  const client = ld?.client;
  // Holds the client's flags only to re-render when they change; reads go
  // through `variation` so LaunchDarkly records which flags are evaluated.
  const [flagValues, setFlagValues] = useState(() => client?.allFlags());
  useEffect(() => {
    if (!client) {
      return;
    }
    const update = () => setFlagValues(client.allFlags());
    update();
    client.on("change", update);
    return () => client.off("change", update);
  }, [client, ld?.context]);
  return useMemo(
    () =>
      new Proxy(flagDefaults, {
        get: (defaults, key) => {
          const defaultValue = Reflect.get(defaults, key);
          if (
            !client ||
            flagValues === undefined ||
            defaultValue === undefined
          ) {
            return defaultValue;
          }
          return client.variation(kebabCase(String(key)), defaultValue);
        },
      }),
    [client, flagValues],
  );
}

// The context to identify, set by the current page's layout.
export const useGlobalLDContext = createGlobalState<
  LDMultiKindContext | undefined
>();

export function launchDarklyContextKey(
  context: LDMultiKindContext | undefined,
) {
  return JSON.stringify(context ?? null);
}

// The `launchDarklyContextKey` of the context whose `identify` last settled.
export const useLaunchDarklyIdentified = createGlobalState<string | undefined>(
  undefined,
);

// True once the client initialized and `identify` settled for the current
// context. Until then, `useLaunchDarkly` returns defaults, cached values, or
// values for the previous context.
export function useLaunchDarklyReady(): boolean {
  const ld = useContext(LDReactContext);
  const [context] = useGlobalLDContext();
  const [identified] = useLaunchDarklyIdentified();
  return (
    ld !== null &&
    ld.initializedState !== "initializing" &&
    identified === launchDarklyContextKey(context)
  );
}
