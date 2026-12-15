import { useFlags } from "launchdarkly-react-client-sdk";
import kebabCase from "lodash/kebabCase";

export const flagDefaults: {
  allowDefaultEnvRollout: boolean;
  commandPaletteDeleteProjects: boolean;
  deploymentBackupSchedule: boolean;
  deploymentCloudBackups: boolean;
  enableNewDashboardVersionNotification: boolean;
  connectionStateCheckIntervalMs: number;
  ephemeralZipExportToken: boolean;
  directorySync: boolean;
  dashboardShowCashUsage: boolean;
  supportTicketForAllPlans: boolean;
  healthDeployProgress: boolean;
  virtualizedFunctionsSidebar: boolean;
  environmentVariableSecrets: boolean;
  preAuthorizeStarterPlan: boolean;
  preAuthorizeProPlan: boolean;
  preAuthorizePaymentMethodChange: boolean;
  tagEditUi: boolean;
  estimateUsageLimitsCost: boolean;
  showLegacyKeyUsage: boolean;
  teamIntegrationsPage: boolean;
  deploymentRecovery: boolean;
  selfServiceTaxId: boolean;
  agentsPage: boolean;
  codemirrorEditors: boolean;
  fastClearTable: boolean;
  usageFunctionBreakdownInMetrics: boolean;
  usageHideFunctionBreakdown: boolean;
  usageDailySpendChart: boolean;
  usageCsvExport: boolean;
  enableIntegrationLinks: { enabled_integrations: string[] };
  validateCustomDomains: boolean;
} = {
  allowDefaultEnvRollout: false,
  commandPaletteDeleteProjects: false,
  deploymentBackupSchedule: false,
  deploymentCloudBackups: false,
  enableNewDashboardVersionNotification: false,
  connectionStateCheckIntervalMs: 2500,
  ephemeralZipExportToken: false,
  directorySync: false,
  dashboardShowCashUsage: false,
  supportTicketForAllPlans: false,
  healthDeployProgress: false,
  virtualizedFunctionsSidebar: false,
  environmentVariableSecrets: false,
  preAuthorizeStarterPlan: false,
  preAuthorizeProPlan: false,
  preAuthorizePaymentMethodChange: false,
  tagEditUi: false,
  estimateUsageLimitsCost: false,
  showLegacyKeyUsage: false,
  teamIntegrationsPage: false,
  deploymentRecovery: false,
  selfServiceTaxId: false,
  agentsPage: false,
  codemirrorEditors: false,
  fastClearTable: false,
  usageFunctionBreakdownInMetrics: false,
  usageHideFunctionBreakdown: false,
  usageDailySpendChart: false,
  usageCsvExport: false,
  enableIntegrationLinks: { enabled_integrations: [] },
  validateCustomDomains: false,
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
