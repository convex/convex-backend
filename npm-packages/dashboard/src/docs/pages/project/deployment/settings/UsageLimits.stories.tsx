import { Meta, StoryObj } from "@storybook/nextjs";
import { SWRConfig } from "swr";
import {
  ConnectedDeploymentContext,
  DeploymentInfoContext,
} from "@common/lib/deploymentContext";
import { mockDeploymentInfo } from "@common/lib/mockDeploymentInfo";
import type { UnitPrice } from "@common/lib/deploymentContext";
import { mockConvexReactClient } from "@common/lib/mockConvexReactClient";
import udfs from "@common/udfs";
import { ConvexProvider } from "convex/react";
import { fn } from "storybook/test";
import { UsageLimitsView } from "@common/features/settings/components/UsageLimitsView";
import type {
  GetCurrentUsageResponse,
  MetricUnit,
} from "@convex-dev/platform/deploymentApi";
import {
  CurrentUsage,
  UsageLimit,
  UsageMetric,
} from "@common/features/settings/components/UsageLimits";
import { EXAMPLE_USAGE_LIMITS } from "@common/features/settings/components/usageLimitsFixtures";

const mockTeam = {
  id: 2,
  slug: "acme",
  name: "Acme Corp",
};

const mockProject = {
  id: 7,
  teamId: mockTeam.id,
  name: "My amazing app",
  slug: "my-amazing-app",
};

// A prod deployment, so the screenshot shows both threshold columns (dev
// deployments hide the warning threshold).
const mockDeployment = {
  id: 11,
  name: "happy-capybara-123",
  deploymentType: "prod" as const,
  kind: "cloud",
  isDefault: true,
  projectId: mockProject.id,
  creator: 1,
  createTime: 0,
  class: "s256",
  deploymentUrl: "https://happy-capybara-123.convex.cloud",
  reference: "production",
  region: "aws-us-east-1",
} as const;

// A standard-plan deployment's usage partway through the month, so both
// windows show a figure for every metric the page lists and each day's usage is
// a slice of the month's.
const EXAMPLE_CURRENT_USAGE: CurrentUsage = {
  functionCalls: { month: 4_500_000, day: 180_000 },
  actionComputeConvexGbHours: { month: 12, day: 0.4 },
  actionComputeNodeJsGbHours: { month: 46, day: 30 },
  databaseIoGb: { month: 120, day: 4.8 },
  searchQueryGb: { month: 8, day: 0.3 },
  dataEgressGb: { month: 36, day: 3 },
  aiGatewayCostDollars: { month: 18.4, day: 0.62 },
};

// Standard-plan list prices in USD per unit, so each configured limit shows its
// approximate cost.
const UNIT_PRICES: Partial<Record<UsageMetric, UnitPrice>> = {
  functionCalls: { listPrice: 0.000002, hasDiscount: false },
  actionComputeConvexGbHours: { listPrice: 0.3, hasDiscount: false },
  actionComputeNodeJsGbHours: { listPrice: 0.3, hasDiscount: false },
  databaseIoGb: { listPrice: 0.2, hasDiscount: false },
  dataEgressGb: { listPrice: 0.12, hasDiscount: false },
};

// The unit /get_current_usage reports each metric's usage in.
const METRIC_UNITS: Record<UsageMetric, MetricUnit> = {
  functionCalls: "calls",
  queryMutationComputeGbHours: "GB-hours",
  actionComputeConvexGbHours: "GB-hours",
  actionComputeNodeJsGbHours: "GB-hours",
  actionComputeCpuGbHours: "GB-hours",
  databaseIoGb: "GB",
  searchQueryGb: "Query-GB",
  dataEgressGb: "GB",
  aiGatewayCostDollars: "dollars",
};

function currentUsageResponse(usage: CurrentUsage): GetCurrentUsageResponse {
  const metrics: GetCurrentUsageResponse["metrics"] = {};
  for (const [metric, windows] of Object.entries(usage)) {
    metrics[metric] = {
      unit: METRIC_UNITS[metric as UsageMetric],
      usage: {
        current_day: windows?.day ?? 0,
        current_month: windows?.month ?? 0,
      },
    };
  }
  return { metrics, seedStatus: "complete" };
}

function renderPage() {
  // The settings sidebar queries the component list (via useNents) through
  // the nearest ConvexProvider, so that one fake is load-bearing.
  const client = mockConvexReactClient().registerQueryFake(
    udfs.components.list,
    () => [],
  );
  const connectedDeployment = {
    deployment: {
      client,
      httpClient: {} as never,
      deploymentUrl: mockDeployment.deploymentUrl,
      adminKey: "storybook-admin-key",
      deploymentName: mockDeployment.name,
    },
    isDisconnected: false,
  };
  return (
    // Fresh SWR cache per mount: the usage-limits fetch is keyed on the
    // deployment URL, which is identical across stories, and the default
    // module-global cache would serve one story's limits to the next.
    <SWRConfig value={{ provider: () => new Map() }}>
      <ConnectedDeploymentContext.Provider value={connectedDeployment}>
        <ConvexProvider client={client}>
          <DeploymentInfoContext.Provider
            value={{
              ...mockDeploymentInfo,
              useCurrentTeam: () => mockTeam,
              useCurrentProject: () => mockProject,
              useCurrentDeployment: () => mockDeployment,
              useIsDeploymentPaused: () => false,
              useLogDeploymentEvent: () => fn(),
              useCurrentDeploymentUnitPrices: () => ({
                unitPrices: UNIT_PRICES,
                isLoading: false,
              }),
              estimateUsageLimitsCost: true,
              deploymentsURI: "/t/acme/my-amazing-app/happy-capybara-123",
              projectsURI: "/t/acme/my-amazing-app",
              teamsURI: "/t/acme",
              isSelfHosted: false,
            }}
          >
            <UsageLimitsView />
          </DeploymentInfoContext.Provider>
        </ConvexProvider>
      </ConnectedDeploymentContext.Provider>
    </SWRConfig>
  );
}

const meta = {
  component: UsageLimitsView,
  parameters: {
    layout: "fullscreen",
    // The threshold table (metric + current usage + Warning + Disable columns)
    // needs its full ~1040px content column to render without the inner
    // overflow-x-auto clipping it, which the default 1024px capture viewport is
    // too narrow to give. Widen the viewport so the whole table fits; the
    // height fits every metric row without an inner scroll.
    screenshotViewport: { width: 1512, height: 1220 },
    // Match the decorator's header to the prod deployment the page renders.
    docsPage: {
      deploymentType: "prod",
    },
    nextjs: {
      router: {
        pathname: "/t/[team]/[project]/[deploymentName]/settings/usage-limits",
        route: "/t/[team]/[project]/[deploymentName]/settings/usage-limits",
        asPath:
          "/t/acme/my-amazing-app/happy-capybara-123/settings/usage-limits",
        query: {
          team: "acme",
          project: "my-amazing-app",
          deploymentName: "happy-capybara-123",
        },
      },
    },
  },
  // The view loads limits and current usage over HTTP from the deployment API
  // (there is no udf to fake), so stub fetch for the deployment's URL and
  // answer /list_usage_limits and /get_current_usage from the story's
  // parameters. Everything else passes through to the real fetch.
  beforeEach: (context) => {
    const parameters = context.parameters as {
      usageLimits?: UsageLimit[];
      currentUsage?: CurrentUsage;
    };
    const limits = parameters.usageLimits ?? [];
    const currentUsage = parameters.currentUsage ?? {};
    const originalFetch = window.fetch;
    window.fetch = async (input, init) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (url.startsWith(mockDeployment.deploymentUrl)) {
        const body = url.endsWith("/list_usage_limits")
          ? { usageLimits: limits }
          : url.endsWith("/get_current_usage")
            ? currentUsageResponse(currentUsage)
            : {};
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return originalFetch(input, init);
    };

    return () => {
      window.fetch = originalFetch;
    };
  },
  render: () => renderPage(),
} satisfies Meta<typeof UsageLimitsView>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  parameters: {
    usageLimits: EXAMPLE_USAGE_LIMITS,
    currentUsage: EXAMPLE_CURRENT_USAGE,
  },
};

export const Empty: Story = {
  parameters: {
    usageLimits: [],
    currentUsage: EXAMPLE_CURRENT_USAGE,
  },
};
