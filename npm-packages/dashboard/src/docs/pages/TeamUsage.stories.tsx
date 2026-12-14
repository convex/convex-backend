import { Meta, StoryObj } from "@storybook/nextjs";
import { mocked } from "storybook/test";
import {
  useUsageTeamDocumentsPerDayByProject,
  useUsageTeamDeploymentCountPerDayByProject,
  useUsageTeamDeploymentCountByType,
} from "hooks/usageMetrics";
import {
  useUsageTeamSummary,
  useUsageTeamMetricsByFunction,
  useDatabaseStoragePerDayByProjectAndClass,
  useDatabaseStoragePerDayByTable,
  useDocumentCountPerDayByTable,
  useDatabaseIOPerDayByProjectAndClass,
  useFunctionCallsPerDayByProjectAndClass,
  useComputePerDayByProject,
  useFileStoragePerDayByProject,
  useSearchStoragePerDayByProject,
  useDataEgressPerDayByProject,
  useSearchQueriesPerDayByProject,
  useDeploymentsByClassAndRegion,
  useAiGatewayCostPerDayByProject,
  useFunctionUsagePerDay,
  DailyFunctionMetrics,
} from "hooks/usageMetrics";
import { useProjectById, useProjectBySlug } from "api/projects";
import { useCurrentBillingPeriod } from "api/usage";
import { TeamUsagePage } from "../../pages/t/[team]/settings/usage";

const AI_GATEWAY_COST_ROWS = [...Array(14).keys()].map((dayIndex) => ({
  ds: `2026-02-${(dayIndex + 8).toString().padStart(2, "0")}`,
  projectId: 7,
  value: 0.18 + dayIndex * 0.11 + (dayIndex % 3) * 0.07,
}));

const PROJECTS = [
  { id: 7, slug: "mordor-logistics", name: "Mordor Logistics" },
  { id: 8, slug: "rivendell-council", name: "Rivendell Council" },
  { id: 9, slug: "shire-post", name: "Shire Post" },
].map((project) => ({
  ...project,
  teamId: 1,
  teamSlug: "acme",
  createTime: 0,
  tags: [],
}));

const DAYS = [...Array(14).keys()].map(
  (dayIndex) => `2026-02-${(dayIndex + 8).toString().padStart(2, "0")}`,
);

const CALLS_BY_PROJECT_ROWS = DAYS.flatMap((ds, dayIndex) =>
  PROJECTS.map((project, projectIndex) => ({
    ds,
    projectId: project.id,
    deploymentClass: "s16",
    metrics: [
      {
        tag: "uncachedQuery",
        value: (3 - projectIndex) * 40_000 + dayIndex * 2_500,
      },
      { tag: "mutation", value: (3 - projectIndex) * 12_000 + dayIndex * 900 },
    ],
  })),
);

const FUNCTIONS = [
  { function: "messages.js:send", componentPath: "", weight: 9 },
  { function: "fellowship.js:listMembers", componentPath: "", weight: 6 },
  { function: "rings.js:forge", componentPath: "", weight: 4 },
  { function: "/api/palantir", componentPath: "", weight: 3 },
  { function: "bakery.js:bakeLembas", componentPath: "lembas", weight: 2 },
  { function: "eagles.js:dispatch", componentPath: "", weight: 1 },
  {
    function: "_system/frontend/tableSize.js:default",
    componentPath: "",
    weight: 3,
  },
  { function: "_system/cli/tables.js:default", componentPath: "", weight: 2 },
  { function: "_system_job/cloud_backup", componentPath: "", weight: 2.5 },
  { function: "_rest", componentPath: "-root-component-", weight: 1.5 },
];

const DEPLOYMENTS = [
  { deploymentType: "prod", share: 0.75 },
  { deploymentType: "dev", share: 0.25 },
];

const FUNCTION_USAGE_ROWS: DailyFunctionMetrics[] = DAYS.flatMap(
  (ds, dayIndex) =>
    FUNCTIONS.flatMap(({ function: fn, componentPath, weight }) =>
      DEPLOYMENTS.map(({ deploymentType, share }) => {
        const scale =
          share * weight * (1 + ((dayIndex * 7 + weight * 3) % 5) / 10);
        return {
          ds,
          projectId: weight > 3 ? 7 : 8,
          function: fn,
          componentPath,
          deploymentType: fn === "_rest" ? null : deploymentType,
          callCount: Math.round(scale * 9_000),
          databaseIO: scale * 40_000_000,
          queryMutationCompute: scale * 0.02,
          actionComputeConvex: scale * 0.01,
          actionComputeNode: scale * 0.01,
          actionComputeUser: scale * 0.01,
          searchQueries: scale * 0.3,
          dataEgress: scale * 5_000_000,
          aiGatewayCost: scale * 0.04,
        };
      }),
    ),
);

function mockFunctionBreakdownInMetrics(
  viewMode: "byFunction" | "byProject",
  projectSlug: string | null,
) {
  window.localStorage.setItem(
    "usageViewMode_businessFunctionCalls",
    JSON.stringify(viewMode),
  );
  mocked(useProjectBySlug).mockReturnValue(
    PROJECTS.find((project) => project.slug === projectSlug),
  );
  mocked(useProjectById).mockImplementation((projectId) => ({
    project: PROJECTS.find((project) => project.id === projectId),
    isLoading: false,
    error: undefined,
  }));
  mocked(useFunctionCallsPerDayByProjectAndClass).mockReturnValue({
    data: CALLS_BY_PROJECT_ROWS,
    error: undefined,
  });
  const project = PROJECTS.find((p) => p.slug === projectSlug);
  mocked(useFunctionUsagePerDay).mockReturnValue({
    data: project
      ? FUNCTION_USAGE_ROWS.filter((row) => row.projectId === project.id)
      : FUNCTION_USAGE_ROWS,
    error: undefined,
  });
}

const meta = {
  component: TeamUsagePage,
  parameters: {
    layout: "fullscreen",
    a11y: {
      test: "todo",
    },
  },
  beforeEach: () => {
    mocked(useCurrentBillingPeriod).mockReturnValue({
      start: "2026-02-01",
      end: "2026-03-01",
    });
    mocked(useUsageTeamDocumentsPerDayByProject).mockReturnValue({
      data: undefined,
      error: undefined,
    });
    mocked(useUsageTeamDeploymentCountPerDayByProject).mockReturnValue({
      data: [{ ds: "2026-02-28", projectId: 1, value: 3 }],
      error: undefined,
    });
    mocked(useUsageTeamDeploymentCountByType).mockReturnValue({
      data: undefined,
      error: undefined,
    });
    mocked(useUsageTeamSummary).mockReturnValue({
      data: [
        {
          deploymentClass: "s16",
          region: "aws-us-east-1",
          databaseStorage: 5_368_709_120,
          databaseIO: 5_368_709_120,
          functionCalls: 5_000_000,
          queryMutationCompute: 10,
          actionComputeConvex: 30,
          actionComputeNode: 20,
          fileStorage: 10_737_418_240,
          searchStorage: 107_374_182,
          dataEgress: 5_368_709_120,
          auditLogBandwidth: 268_435_456,
          searchQueries: 500,
          actionComputeUser: 30,
          deploymentCount: 3,
          pausedDeploymentCount: 1,
          idleDeploymentCount: 1,
        },
      ],
      error: undefined,
    });
    mocked(useUsageTeamMetricsByFunction).mockReturnValue({
      data: undefined,
      error: undefined,
    });
    mocked(useDatabaseStoragePerDayByProjectAndClass).mockReturnValue({
      data: undefined,
      error: undefined,
    });
    mocked(useDatabaseStoragePerDayByTable).mockReturnValue({
      data: undefined,
      error: undefined,
    });
    mocked(useDocumentCountPerDayByTable).mockReturnValue({
      data: undefined,
      error: undefined,
    });
    mocked(useDatabaseIOPerDayByProjectAndClass).mockReturnValue({
      data: undefined,
      error: undefined,
    });
    mocked(useFunctionCallsPerDayByProjectAndClass).mockReturnValue({
      data: undefined,
      error: undefined,
    });
    mocked(useComputePerDayByProject).mockReturnValue({
      data: undefined,
      error: undefined,
    });
    mocked(useFileStoragePerDayByProject).mockReturnValue({
      data: undefined,
      error: undefined,
    });
    mocked(useSearchStoragePerDayByProject).mockReturnValue({
      data: undefined,
      error: undefined,
    });
    mocked(useDataEgressPerDayByProject).mockReturnValue({
      data: undefined,
      error: undefined,
    });
    mocked(useSearchQueriesPerDayByProject).mockReturnValue({
      data: undefined,
      error: undefined,
    });
    mocked(useDeploymentsByClassAndRegion).mockReturnValue({
      data: undefined,
      error: undefined,
    });
    mocked(useAiGatewayCostPerDayByProject).mockReturnValue({
      data: AI_GATEWAY_COST_ROWS,
      error: undefined,
    });
  },
} satisfies Meta<typeof TeamUsagePage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const AiGateway: Story = {
  name: "AI Gateway",
  parameters: {
    screenshotSelector: '[data-testid="ai-gateway-usage"]',
    nextjs: {
      router: {
        pathname: "/t/[team]/settings/usage",
        query: { team: "acme", section: "aiGatewayCost" },
      },
    },
  },
};

const FUNCTION_BREAKDOWN_FLAG = {
  docsPage: { launchDarkly: { usageFunctionBreakdownInMetrics: true } },
};

export const FunctionBreakdownMovedNotice: Story = {
  decorators: [
    (Story) => {
      mockFunctionBreakdownInMetrics("byProject", null);
      return <Story />;
    },
  ],
  parameters: {
    docsPage: {
      launchDarkly: {
        usageFunctionBreakdownInMetrics: true,
        usageHideFunctionBreakdown: true,
      },
    },
  },
};

export const FunctionCallsByProject: Story = {
  decorators: [
    (Story) => {
      mockFunctionBreakdownInMetrics("byProject", null);
      return <Story />;
    },
  ],
  parameters: {
    ...FUNCTION_BREAKDOWN_FLAG,
    nextjs: {
      router: {
        pathname: "/t/[team]/settings/usage",
        query: { team: "acme", section: "functionCalls" },
      },
    },
  },
};

export const FunctionCallsCsvExport: Story = {
  ...FunctionCallsByProject,
  parameters: {
    ...FunctionCallsByProject.parameters,
    docsPage: {
      launchDarkly: {
        usageFunctionBreakdownInMetrics: true,
        usageCsvExport: true,
      },
    },
  },
};

export const FunctionCallsByFunction: Story = {
  decorators: [
    (Story) => {
      mockFunctionBreakdownInMetrics("byFunction", "mordor-logistics");
      return <Story />;
    },
  ],
  parameters: {
    ...FUNCTION_BREAKDOWN_FLAG,
    nextjs: {
      router: {
        pathname: "/t/[team]/settings/usage",
        query: {
          team: "acme",
          section: "functionCalls",
          projectSlug: "mordor-logistics",
        },
      },
    },
  },
};

export const FunctionCallsByFunctionAllProjects: Story = {
  decorators: [
    (Story) => {
      mockFunctionBreakdownInMetrics("byFunction", null);
      return <Story />;
    },
  ],
  parameters: {
    ...FUNCTION_BREAKDOWN_FLAG,
    nextjs: {
      router: {
        pathname: "/t/[team]/settings/usage",
        query: { team: "acme", section: "functionCalls" },
      },
    },
  },
};

export const FunctionCallsLoading: Story = {
  parameters: {
    nextjs: {
      router: {
        pathname: "/t/[team]/settings/usage",
        query: { team: "acme", section: "functionCalls" },
      },
    },
  },
};

export const FunctionCallsCsvExportLoading: Story = {
  parameters: {
    ...FunctionCallsLoading.parameters,
    docsPage: {
      launchDarkly: {
        usageFunctionBreakdownInMetrics: true,
        usageCsvExport: true,
      },
    },
  },
};
