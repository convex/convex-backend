import { Meta, StoryObj } from "@storybook/nextjs";
import { mocked } from "storybook/test";
import type { GetPricesPeriodResponse as PricesPeriod } from "generatedApi";
import {
  summarizeDailyUsage,
  type DailyUsageSummaryRow,
} from "hooks/usageMetrics";
import { flagDefaults, useLaunchDarkly } from "hooks/useLaunchDarkly";
import { BusinessPlanSummary } from "./PlanSummary";

const meta = {
  component: BusinessPlanSummary,
  parameters: { a11y: { test: "todo" } },
} satisfies Meta<typeof BusinessPlanSummary>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Primary: Story = {
  args: {
    hasSubscription: true,
    showEntitlements: true,
    isBusinessPlan: false,
    aiGatewayCost: 1.2345,
    summary: [
      {
        deploymentClass: "s16",
        region: "aws-us-east-1",
        databaseStorage: 8 * 1024 * 1024,
        databaseIO: 3072 * 1024 * 1024,
        functionCalls: 200000,
        queryMutationCompute: 60,
        actionComputeConvex: 120,
        actionComputeNode: 60,
        actionComputeUser: 120,
        fileStorage: 12 * 1024,
        searchStorage: 0,
        dataEgress: 8,
        auditLogBandwidth: 4,
        searchQueries: 0,
        deploymentCount: 10,
        pausedDeploymentCount: 2,
        idleDeploymentCount: 3,
      },
      {
        deploymentClass: "s16",
        region: "aws-eu-west-1",
        databaseStorage: 2 * 1024 * 1024,
        databaseIO: 1024 * 1024 * 1024,
        functionCalls: 50000,
        queryMutationCompute: 20,
        actionComputeConvex: 40,
        actionComputeNode: 20,
        actionComputeUser: 40,
        fileStorage: 3 * 1024,
        searchStorage: 0,
        dataEgress: 2,
        auditLogBandwidth: 0,
        searchQueries: 0,
        deploymentCount: 2,
        pausedDeploymentCount: 0,
        idleDeploymentCount: 1,
      },
    ],
    entitlements: {
      teamMaxDatabaseBandwidth: 1024 * 1024 * 1024,
      teamMaxDatabaseStorage: 512 * 1024 * 1024, // 512 MB in bytes
      teamMaxFileBandwidth: 1024 * 1024 * 1024,
      teamMaxFileStorage: 1024 * 1024 * 1024,
      teamMaxFunctionCalls: 1000000,
      teamMaxActionCompute: 20,
      teamMaxSearchQueries: 50000,
      teamMaxVectorBandwidth: 512 * 1024 * 1024,
      teamMaxVectorStorage: 256 * 1024 * 1024,
      maxTeamMembers: 50000,
      logStreamingEnabled: true,
      customDomainsEnabled: true,
      maxCustomDomains: 100,
      wildcardDomainsEnabled: false,
      maxWildcardDomains: 2,
      customRolesEnabled: true,
      customAuditLogsInLogStreamsConfigEnabled: true,
      streamingExportEnabled: true,
      periodicBackupsEnabled: true,
      maxCloudBackups: 50,
      maxChefTokens: 8500000,
      ssoEnabled: false,
      directorySyncEnabled: false,
      auditLogRetentionDays: 90,
      maxDeployments: 40,
      managementApiEnabled: true,
      previewDeploymentRetentionDays: 1,
      deploymentClassSelectionEnabled: false,
    },
  },
};

const GB = 2 ** 30;

const price = (amount: string, includedUnits: string) => ({
  rate: { amount, consumedUnits: Number(includedUnits) },
  includedUnits,
  roundUpUnits: false,
});

const dailySpendPeriod: PricesPeriod = {
  start: Date.UTC(2026, 10, 1),
  end: Date.UTC(2026, 11, 1),
  plan: { planType: "CONVEX_BUSINESS" },
  metrics: {
    functionCalls: price("0.000002", "25000000"),
    queryMutationComputeGbHours: price("0.3", "100"),
    actionComputeCpuGbHours: price("0.3", "100"),
    actionComputeNodeJsGbHours: price("0.3", "50"),
    databaseIoGb: price("0.2", "50"),
    databaseStorageGb: price("0.2", "50"),
    fileStorageGb: price("0.03", "100"),
    searchStorageGb: price("0.5", "1"),
    searchQueryGb: price("0.1", "50"),
    dataEgressGb: price("0.12", "50"),
    activeDeployments: price("2", "0"),
  },
};

const dailyUsage: DailyUsageSummaryRow[] = Array.from(
  { length: 30 },
  (_, i) => {
    const wave = 1 + 0.4 * Math.sin(i / 2) + (i % 7 >= 5 ? -0.3 : 0);
    return {
      ds: `2026-11-${String(i + 1).padStart(2, "0")}`,
      projectId: 1,
      deploymentClass: "s16",
      region: "aws-us-east-1",
      functionCalls: 1_800_000 * wave,
      queryMutationCompute: 4 * wave,
      actionComputeConvex: 0,
      actionComputeNode: 3 * wave,
      actionComputeUser: 6 * wave,
      databaseIO: 6 * GB * wave,
      databaseStorage: (60 + i) * GB,
      fileStorage: 120 * GB,
      searchStorage: 2 * GB,
      searchQueries: 3 * wave,
      dataEgress: 4 * GB * wave,
      auditLogBandwidth: 0,
      deploymentCount: 6,
      pausedDeploymentCount: 1,
      idleDeploymentCount: 1,
    };
  },
);

const aiGatewayCostByDay = dailyUsage.map(({ ds }, i) => ({
  ds,
  projectId: 1,
  value: i % 3 === 0 ? 4.5 : 1.25,
}));

function mockDailySpendFlags() {
  mocked(useLaunchDarkly).mockReturnValue({
    ...flagDefaults,
    dashboardShowCashUsage: true,
    usageDailySpendChart: true,
    usageCsvExport: true,
  });
}

export const WithDailySpend: Story = {
  beforeEach: mockDailySpendFlags,
  args: {
    isBusinessPlan: true,
    isCurrentBillingPeriod: false,
    summary: summarizeDailyUsage(dailyUsage),
    aiGatewayCost: aiGatewayCostByDay.reduce(
      (sum, { value }) => sum + value,
      0,
    ),
    pricing: {
      status: "ready",
      periods: [
        {
          period: dailySpendPeriod,
          range: { from: "2026-11-01", to: "2026-11-30" },
        },
      ],
    },
    pricedUsage: {
      status: "ready",
      summaries: [
        {
          period: dailySpendPeriod,
          summary: summarizeDailyUsage(dailyUsage),
          days: dailyUsage,
        },
      ],
    },
    showDailySpend: true,
    aiGatewayCostByDay,
  },
};

export const WithDailySpendLoading: Story = {
  beforeEach: WithDailySpend.beforeEach,
  args: {
    isBusinessPlan: true,
    isCurrentBillingPeriod: false,
    pricing: { status: "loading" },
    pricedUsage: { status: "loading" },
    showDailySpend: true,
  },
};

export const WithDailySpendEmpty: Story = {
  beforeEach: WithDailySpend.beforeEach,
  args: {
    ...WithDailySpend.args,
    summary: summarizeDailyUsage([]),
    aiGatewayCost: 0,
    pricedUsage: {
      status: "ready",
      summaries: [
        {
          period: dailySpendPeriod,
          summary: summarizeDailyUsage([]),
          days: [],
        },
      ],
    },
    aiGatewayCostByDay: [],
  },
};

// One project's part of the team's usage in `WithDailySpend`.
const projectDailyUsage: DailyUsageSummaryRow[] = dailyUsage.map((row) => ({
  ...row,
  ...Object.fromEntries(
    Object.entries(row)
      .filter(([, value]) => typeof value === "number")
      .map(([field, value]) => [field, (value as number) * 0.4]),
  ),
  projectId: 1,
}));

export const WithDailySpendFiltered: Story = {
  beforeEach: WithDailySpend.beforeEach,
  args: {
    ...WithDailySpend.args,
    isFiltered: true,
    summary: summarizeDailyUsage(projectDailyUsage),
    aiGatewayCost: 0,
    aiGatewayCostByDay: [],
    pricedUsage: {
      status: "ready",
      summaries: [
        {
          period: dailySpendPeriod,
          summary: summarizeDailyUsage(projectDailyUsage),
          teamSummary: summarizeDailyUsage(dailyUsage),
          days: projectDailyUsage,
        },
      ],
    },
  },
};

// Safari used to keep rows at their wide-viewport height when the viewport
// shrank, so wrapped values overlapped the next row; resizing only the
// table's container, or loading at a narrow width, didn't show it. The play
// function narrows the Storybook canvas iframe step by step, as when resizing
// the window from large to small: open the story in Safari to check it.
export const ShrinkingViewport: Story = {
  args: Primary.args,
  beforeEach: restorePreviewIframeWidth,
  play: async () => {
    const frame = storybookPreviewIframe();
    if (!frame) return;
    for (let width = 1400; width >= 360; width -= 20) {
      frame.style.width = `${width}px`;
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  },
};

// Storybook's UI reuses the preview iframe for the next story, so put its
// width back when a story that resizes it is torn down.
function restorePreviewIframeWidth() {
  const frame = storybookPreviewIframe();
  const width = frame?.style.width;
  return () => {
    if (frame && width !== undefined) frame.style.width = width;
  };
}

// Storybook's UI renders the story in this same-origin iframe, whose size is
// the story's viewport. Test runners and the standalone iframe.html have none.
function storybookPreviewIframe() {
  // `frameElement` comes from the parent page's realm, where `instanceof`
  // this window's HTMLIFrameElement is false.
  const frame = window.frameElement as HTMLIFrameElement | null;
  return frame?.id === "storybook-preview-iframe" ? frame : null;
}

// The same check with the Spend column and the daily spend chart's series
// dots before each resource name.
export const ShrinkingViewportWithDailySpend: Story = {
  ...ShrinkingViewport,
  args: WithDailySpend.args,
  beforeEach: [restorePreviewIframeWidth, mockDailySpendFlags],
};
