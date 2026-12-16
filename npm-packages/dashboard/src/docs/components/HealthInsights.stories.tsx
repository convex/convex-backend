import type { Meta, StoryObj } from "@storybook/nextjs";
import { ConvexProvider } from "convex/react";
import { fn, mocked } from "storybook/test";
import udfs from "@common/udfs";
import { mockConvexReactClient } from "@common/lib/mockConvexReactClient";
import {
  ConnectedDeploymentContext,
  DeploymentInfoContext,
} from "@common/lib/deploymentContext";
import { mockDeploymentInfo } from "@common/lib/mockDeploymentInfo";
import { Insight, useInsights, useInsightsPeriod } from "api/insights";
import { useCurrentDeployment } from "api/deployments";
import { SmallInsightsSummary } from "components/health/SmallInsightsSummary";
import { InsightSummaryBreakdown } from "components/health/InsightsSummaryBreakdown";

const NOW = new Date("2026-08-01T14:25:00Z").getTime();
const HOUR = 60 * 60 * 1000;
const PERIOD_FROM = NOW - 72 * HOUR;

const deploymentName = "happy-capybara-123";
const deploymentUrl = `https://${deploymentName}.convex.cloud`;

/**
 * One count per hour of the insights period, in the `YYYY-MM-DD HH:00:00` UTC
 * format `useInsights` hands to the charts.
 */
function hourlyCounts(count: (hourIndex: number) => number) {
  const firstHour = Math.floor(PERIOD_FROM / HOUR) * HOUR;
  return Array.from({ length: Math.ceil((NOW - firstHour) / HOUR) }, (_, i) => {
    const hour = new Date(firstHour + i * HOUR).toISOString();
    return {
      hour: `${hour.slice(0, 10)} ${hour.slice(11, 13)}:00:00`,
      count: count(i),
    };
  });
}

/** A steady rate around `average` with some deterministic noise. */
const steady = (average: number, seed: number) => (i: number) =>
  Math.round(
    average *
      (1 + 0.2 * Math.sin((i + seed) * 0.9) + 0.12 * Math.sin(i * 2.3 + seed)),
  );

/** Mostly zero, with a few bursts. */
const bursty = (peak: number, seed: number) => (i: number) =>
  ((i + seed) * 7) % 13 < 3
    ? Math.round(peak * (0.4 + 0.6 * Math.abs(Math.sin(i + seed))))
    : 0;

const secondsAgo = (seconds: number) =>
  new Date(NOW - seconds * 1000).toISOString();

const writeConflictsRetried: Insight = {
  kind: "occRetried",
  functionId: "messages:send",
  componentPath: null,
  details: {
    occCalls: 5_120,
    occTableName: "channels",
    hourlyCounts: hourlyCounts(steady(70, 1)),
    recentEvents: [
      {
        timestamp: secondsAgo(117),
        id: "507977cd-6770-48a1-9f0e-3c1b2d8e4f61",
        request_id: "6434b7aff1f71085",
        occ_document_id: "k57a3m9xq2f8vd1c6hpb0rtwn47yjs5e",
        occ_write_source: "messages:send",
        occ_retry_count: 1,
      },
      {
        timestamp: secondsAgo(117),
        id: "1e6148fc-8a95-48f7-b3d2-90ac5e17f2b8",
        request_id: "6434b7aff1f71085",
        occ_document_id: "k57a3m9xq2f8vd1c6hpb0rtwn47yjs5e",
        occ_write_source: "channels:markRead",
        occ_retry_count: 0,
      },
      {
        timestamp: secondsAgo(626),
        id: "668c220c-cab4-4192-8e6d-7f30b9a4c1d5",
        request_id: "15c74d396fdc3a32",
        occ_document_id: "k5713b8p0wq6nfz4c2mh9xyd8e7sjr1a",
        occ_write_source: "messages:send",
        occ_retry_count: 0,
      },
      {
        timestamp: secondsAgo(971),
        id: "c48c4bc6-61d7-4815-a02f-5be93d7c6a04",
        request_id: "f784bb05fd9d6d0b",
        occ_document_id: "k57a3m9xq2f8vd1c6hpb0rtwn47yjs5e",
        occ_write_source: "messages:send",
        occ_retry_count: 1,
      },
      {
        timestamp: secondsAgo(971),
        id: "82c7fd2e-8311-4466-9b5a-e1f04c8d273b",
        request_id: "f784bb05fd9d6d0b",
        occ_document_id: "k57a3m9xq2f8vd1c6hpb0rtwn47yjs5e",
        occ_write_source: "messages:send",
        occ_retry_count: 0,
      },
      {
        timestamp: secondsAgo(1_942),
        id: "b2517e8c-c26a-4a69-8f13-6d0e5b72a9c4",
        request_id: "3b53f0e53f178aa7",
        occ_document_id: "k5762d4hq9m1xvt8e0cb3wnrj5ys7fa2",
        occ_write_source: "channels:markRead",
        occ_retry_count: 0,
      },
    ],
  },
};

// In the order `useInsights` sorts them: critical before warnings.
const insights: Insight[] = [
  {
    kind: "documentsReadLimit",
    functionId: "messages:list",
    componentPath: null,
    details: {
      count: 42,
      hourlyCounts: hourlyCounts(bursty(4, 0)),
      recentEvents: [],
    },
  },
  {
    kind: "occFailedPermanently",
    functionId: "messages:send",
    componentPath: null,
    details: {
      occCalls: 18,
      occTableName: "channels",
      hourlyCounts: hourlyCounts(bursty(2, 5)),
      recentEvents: [],
    },
  },
  {
    kind: "bytesReadThreshold",
    functionId: "users:search",
    componentPath: null,
    details: {
      count: 1_340,
      hourlyCounts: hourlyCounts(steady(18, 4)),
      recentEvents: [],
    },
  },
  writeConflictsRetried,
];

const mockClient = mockConvexReactClient()
  .registerQueryFake(udfs.components.list, () => [])
  .registerQueryFake(udfs.paginatedDeploymentEvents.default, () => ({
    page: [],
    isDone: true,
    continueCursor: "",
  }));

const mockConnectedDeployment = {
  deployment: {
    client: mockClient,
    httpClient: {} as never,
    deploymentUrl,
    adminKey: "storybook-admin-key",
    deploymentName,
  },
  isDisconnected: false,
};

const meta = {
  beforeEach: () => {
    const originalDateNow = Date.now;
    Date.now = () => NOW;

    mocked(useInsights).mockReturnValue(insights);
    mocked(useInsightsPeriod).mockReturnValue({
      from: new Date(PERIOD_FROM).toISOString(),
      to: new Date(NOW).toISOString(),
    });
    mocked(useCurrentDeployment).mockReturnValue({
      id: 12,
      name: deploymentName,
      deploymentType: "prod",
      kind: "cloud",
      isDefault: true,
      projectId: 7,
      creator: 1,
      createTime: NOW - 90 * 24 * HOUR,
      class: "s256",
      deploymentUrl,
      reference: "production",
      region: "aws-us-east-1",
    });

    return () => {
      Date.now = originalDateNow;
    };
  },
  decorators: [
    (Story) => (
      <ConnectedDeploymentContext.Provider value={mockConnectedDeployment}>
        <ConvexProvider client={mockClient}>
          <DeploymentInfoContext.Provider
            value={{
              ...mockDeploymentInfo,
              deploymentsURI: "/t/acme/my-amazing-app/happy-capybara-123",
            }}
          >
            <Story />
          </DeploymentInfoContext.Provider>
        </ConvexProvider>
      </ConnectedDeploymentContext.Provider>
    ),
  ],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  parameters: {
    // Each `InsightsSummaryListItem` is a button that contains the severity
    // tooltip triggers and the help link.
    a11y: {
      config: { rules: [{ id: "nested-interactive", enabled: false }] },
    },
  },
  render: () => (
    <div className="w-4xl">
      <SmallInsightsSummary onViewAll={fn()} canViewInsights />
    </div>
  ),
};

export const InsightBreakdown: Story = {
  parameters: { screenshotViewport: { width: 1280, height: 1100 } },
  render: () => (
    <div className="w-304">
      <InsightSummaryBreakdown insight={writeConflictsRetried} />
    </div>
  ),
};
