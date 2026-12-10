import { useFlags } from "launchdarkly-react-client-sdk";
import kebabCase from "lodash/kebabCase";

export const flagDefaults: {
  allowDefaultEnvRollout: boolean;
  commandPaletteDeleteProjects: boolean;
  deploymentCloudBackups: boolean;
  enableNewDashboardVersionNotification: boolean;
  connectionStateCheckIntervalMs: number;
  ephemeralZipExportToken: boolean;
  directorySync: boolean;
  promos: boolean;
  dashboardShowCashUsage: boolean;
  s3ExportIntegration: boolean;
  showFivetranSyncProgress: boolean;
  supportTicketForAllPlans: boolean;
  healthDeployProgress: boolean;
  virtualizedFunctionsSidebar: boolean;
  environmentVariableSecrets: boolean;
  preAuthorizeStarterPlan: boolean;
  preAuthorizePaymentMethodChange: boolean;
  tagEditUi: boolean;
  estimateUsageLimitsCost: boolean;
  dailyUsageSummaries: boolean;
  showLegacyKeyUsage: boolean;
  teamIntegrationsPage: boolean;
  projectRecovery: boolean;
  deploymentRecovery: boolean;
  selfServiceTaxId: boolean;
  agentsPage: boolean;
  codemirrorEditors: boolean;
  fastClearTable: boolean;
  usageFunctionBreakdownInMetrics: boolean;
  usageHideFunctionBreakdown: boolean;
  enableIntegrationLinks: { enabled_integrations: string[] };
} = {
  allowDefaultEnvRollout: false,
  commandPaletteDeleteProjects: false,
  deploymentCloudBackups: false,
  enableNewDashboardVersionNotification: false,
  connectionStateCheckIntervalMs: 2500,
  ephemeralZipExportToken: false,
  directorySync: false,
  promos: false,
  dashboardShowCashUsage: false,
  s3ExportIntegration: false,
  showFivetranSyncProgress: false,
  supportTicketForAllPlans: false,
  healthDeployProgress: false,
  virtualizedFunctionsSidebar: false,
  environmentVariableSecrets: false,
  preAuthorizeStarterPlan: false,
  preAuthorizePaymentMethodChange: false,
  tagEditUi: false,
  estimateUsageLimitsCost: false,
  dailyUsageSummaries: false,
  showLegacyKeyUsage: false,
  teamIntegrationsPage: false,
  projectRecovery: false,
  deploymentRecovery: false,
  selfServiceTaxId: false,
  agentsPage: false,
  codemirrorEditors: false,
  fastClearTable: false,
  usageFunctionBreakdownInMetrics: false,
  usageHideFunctionBreakdown: false,
  enableIntegrationLinks: { enabled_integrations: [] },
};

export const flagDefaultsKebabCase = Object.entries(flagDefaults).reduce(
  (carry, [key, value]) => ({ ...carry, [kebabCase(key)]: value }),
  {} as { [key: string]: any },
);

// useLaunchDarkly is a thin wrapper on LaunchDarkly's react sdk which adds manual to flag keys.
// At some point, we can generate this file.
export function useLaunchDarkly() {
  return useFlags<typeof flagDefaults>();
}
