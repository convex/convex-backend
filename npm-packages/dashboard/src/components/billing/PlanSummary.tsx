import { Sheet } from "@ui/Sheet";
import sortBy from "lodash/sortBy";
import { Tooltip } from "@ui/Tooltip";
import { HelpTooltip } from "@ui/HelpTooltip";
import {
  formatBytes,
  formatNumberCompact,
  toNumericUTC,
} from "@common/lib/format";
import {
  summarizeDailyUsageOn,
  type DailyMetricByProject,
  type UsageSummaryRow,
} from "hooks/usageMetrics";
import { useLaunchDarkly } from "hooks/useLaunchDarkly";
import { formatQuantity } from "./lib/formatQuantity";
import { ReactNode, useEffect, useMemo, useState } from "react";
import { captureException } from "@sentry/nextjs";
import { TeamEntitlementsResponse } from "generatedApi";

import { CrossCircledIcon, ChevronRightIcon } from "@radix-ui/react-icons";
import { cn } from "@ui/cn";
import Link from "next/link";
import { useRouter } from "next/router";
import { Donut } from "@ui/Donut";
import { Sparklines, SparklinesCurve } from "react-sparklines";
import { Loading } from "@ui/Loading";
import type { UsagePricing } from "./lib/usagePrices";
import { UsageSkeletonBlock } from "./UsageChartSkeleton";
import {
  getMultiPeriodUsageSpend,
  getUsageSpend,
  getIncludedUsage,
  hasIncludedUsage,
  isGaugeMetric,
  isPriced,
  formatSpend,
} from "./lib/usageSpend";
import type { PricedUsageState, UsageSpend } from "./lib/usageSpend";
import {
  DailySpendChart,
  getDailySpendRows,
  type DailySpendSeries,
} from "./DailySpendChart";
import {
  UsageCsvExportContext,
  useUsageCsvExportButton,
} from "./ExportCsvButton";

const BUSINESS_METRIC_TO_SECTION: Record<string, string> = {
  functionCalls: "functionCalls",
  compute: "compute",
  databaseStorage: "databaseStorage",
  databaseIO: "databaseIO",
  fileStorage: "filesStorage",
  searchStorage: "searchStorage",
  searchQueries: "searchQueries",
  dataEgress: "dataEgress",
  auditLogBandwidth: "auditLogBandwidth",
  aiGatewayCost: "aiGatewayCost",
  deploymentCount: "deployments",
};

const SELF_SERVE_METRIC_TO_SECTION: Record<string, string> = {
  functionCalls: "functionCalls",
  actionCompute: "actionCompute",
  databaseStorage: "databaseStorage",
  databaseIO: "databaseIO",
  fileStorage: "filesStorage",
  searchStorage: "searchStorage",
  searchQueries: "searchQueries",
  dataEgress: "dataEgress",
  auditLogBandwidth: "auditLogBandwidth",
  aiGatewayCost: "aiGatewayCost",
  deploymentCount: "deployments",
};

type BusinessMetricKey =
  | keyof Omit<UsageSummaryRow, "deploymentClass" | "region">
  | "compute"
  | "actionCompute"
  | "aiGatewayCost"
  | "deploymentCount";

type Section = {
  metric: BusinessMetricKey;
  entitlement?: {
    [K in keyof TeamEntitlementsResponse]: TeamEntitlementsResponse[K] extends number
      ? K
      : never;
  }[keyof TeamEntitlementsResponse];
  format: (value: number) => string;
  detail: string;
  title: string;
  suffix?: string;
  // The plan caps usage at the included limit instead of billing beyond it, so
  // the metric has no spend.
  noOnDemand?: boolean;
  // The plan includes none of this metric; the whole amount bills on demand.
  allOnDemand?: boolean;
};

const businessSections: Section[] = [
  {
    metric: "functionCalls",
    format: formatNumberCompact,
    detail: "The number of function calls across all deployments",
    title: "Function Calls",
  },
  {
    metric: "compute",
    format: (n: number) => formatQuantity(n, "actionCompute"),
    detail:
      "The total execution time of functions multiplied by their allocated RAM",
    title: "Compute",
  },
  {
    metric: "databaseStorage",
    format: formatBytes,
    detail:
      "The total size of all documents and indexes stored in your projects",
    title: "Database Storage",
  },
  {
    metric: "databaseIO",
    format: formatBytes,
    detail: "The amount of data read and written to the database",
    title: "Database I/O",
  },
  {
    metric: "fileStorage",
    format: formatBytes,
    detail: "The total size of all files stored in your projects",
    title: "File Storage",
  },
  {
    metric: "searchStorage",
    format: formatBytes,
    detail: "The total size of all text and vector search indexes stored",
    title: "Search Storage",
  },
  {
    metric: "searchQueries",
    format: (n: number) => formatQuantity(n, "textSearch"),
    detail: "The total query-GB of text and vector search queries",
    title: "Search Queries",
  },
  {
    metric: "dataEgress",
    format: formatBytes,
    detail:
      "The amount of data egressed via file serving, fetch requests, and log streaming",
    title: "Data Egress",
  },
  {
    metric: "auditLogBandwidth",
    format: formatBytes,
    detail:
      "The amount of audit log data egressed to your configured S3 bucket.",
    title: "Audit Log Bandwidth",
  },
  {
    metric: "aiGatewayCost",
    format: (v: number) => formatQuantity(v, "currency"),
    detail: "Spend on Convex-managed AI models through the AI gateway",
    title: "AI Gateway",
    allOnDemand: true,
  },
  {
    metric: "deploymentCount",
    format: formatNumberCompact,
    detail: "The number of deployments across all projects",
    title: "Deployments",
  },
];

const selfServeSections: Section[] = [
  {
    metric: "functionCalls",
    entitlement: "teamMaxFunctionCalls",
    format: formatNumberCompact,
    detail:
      "The number of times any query, mutation, file access or other function was called",
    title: "Function Calls",
  },
  {
    metric: "actionCompute",
    entitlement: "teamMaxActionCompute",
    format: formatNumberCompact,
    suffix: "GB-hours",
    detail:
      "The execution time of all actions multiplied by their allocated amount of RAM",
    title: "Action Compute",
  },
  {
    metric: "databaseStorage",
    entitlement: "teamMaxDatabaseStorage",
    format: formatBytes,
    detail:
      "The total size of all documents and indexes stored in your projects",
    title: "Database Storage",
  },
  {
    metric: "databaseIO",
    entitlement: "teamMaxDatabaseBandwidth",
    format: formatBytes,
    detail: "The amount of data read and written to the database",
    title: "Database I/O",
  },
  {
    metric: "fileStorage",
    entitlement: "teamMaxFileStorage",
    format: formatBytes,
    detail: "The total size of all files stored in your projects",
    title: "File Storage",
  },
  {
    metric: "dataEgress",
    entitlement: "teamMaxFileBandwidth",
    format: formatBytes,
    detail:
      "The amount of data egressed by file serving, fetch calls in actions, log streams, and streaming export.",
    title: "Data Egress",
  },
  {
    metric: "auditLogBandwidth",
    format: formatBytes,
    detail:
      "The amount of audit log data egressed to your configured S3 bucket.",
    title: "Audit Log Bandwidth",
  },
  {
    metric: "searchStorage",
    entitlement: "teamMaxVectorStorage",
    format: formatBytes,
    detail: "The total size of all text and vector search indexes stored",
    title: "Search Storage",
  },
  {
    metric: "searchQueries",
    entitlement: "teamMaxSearchQueries",
    format: (n: number) => formatQuantity(n, "textSearch"),
    detail: "The total query-GB of text and vector search queries",
    title: "Search Queries",
  },
  {
    metric: "deploymentCount",
    entitlement: "maxDeployments",
    format: formatNumberCompact,
    detail: "The current number of deployments across all projects",
    title: "Deployments",
    noOnDemand: true,
  },
  {
    metric: "aiGatewayCost",
    format: (v: number) => formatQuantity(v, "currency"),
    detail: "Spend on Convex-managed AI models through the AI gateway",
    title: "AI Gateway",
    allOnDemand: true,
  },
];

export function BusinessPlanSummary({
  summary: periodSummary,
  error,
  aiGatewayCost: periodAiGatewayCost,
  aiGatewayCostError,
  isBusinessPlan = true,
  entitlements,
  hasSubscription = false,
  subscriptionLoading = false,
  showEntitlements = false,
  isCurrentBillingPeriod = true,
  pricing = { status: "unavailable", reason: "unsupported-period" },
  isFiltered = false,
  pricedUsage = { status: "loading" },
  showDailySpend = false,
  aiGatewayCostByDay,
}: {
  summary?: UsageSummaryRow[];
  error?: any;
  aiGatewayCost?: number;
  aiGatewayCostError?: any;
  isBusinessPlan?: boolean;
  entitlements?: TeamEntitlementsResponse;
  hasSubscription?: boolean;
  subscriptionLoading?: boolean;
  showEntitlements?: boolean;
  isCurrentBillingPeriod?: boolean;
  pricing?: UsagePricing;
  // Usage is filtered to a project or component.
  isFiltered?: boolean;
  pricedUsage?: PricedUsageState;
  // Shows spend by day above the line items, which double as its legend.
  showDailySpend?: boolean;
  aiGatewayCostByDay?: DailyMetricByProject[];
}) {
  const router = useRouter();
  const { dashboardShowCashUsage, usageCsvExport } = useLaunchDarkly();
  const { register: registerCsvExport, button: exportButton } =
    useUsageCsvExportButton("Usage breakdown");
  const showSpend =
    dashboardShowCashUsage &&
    (pricing.status === "ready" || pricing.status === "loading");
  const activeSections = isBusinessPlan ? businessSections : selfServeSections;
  // Only show the audit log egress section for teams that can configure custom audit logs.
  const showAuditLogBandwidth =
    entitlements?.customAuditLogsInLogStreamsConfigEnabled === true;
  const visibleSections = useMemo(() => {
    const sections = activeSections.filter(
      (section) =>
        section.metric !== "auditLogBandwidth" || showAuditLogBandwidth,
    );
    return showDailySpend ? sortMonthlyBilledLast(sections) : sections;
  }, [activeSections, showAuditLogBandwidth, showDailySpend]);
  const dailySpend = useMemo(
    () =>
      showDailySpend
        ? getDailySpendRows(
            pricedUsage,
            aiGatewayCostByDay,
            aiGatewayCostError !== undefined,
            visibleSections
              .map(({ metric }) => metric)
              .filter((metric) => !isGaugeMetric(metric)),
          )
        : undefined,
    [
      showDailySpend,
      pricedUsage,
      aiGatewayCostByDay,
      aiGatewayCostError,
      visibleSections,
    ],
  );
  const dailySpendSeries = useMemo(() => {
    const totals = new Map<string, number>();
    for (const { metrics } of dailySpend?.days ?? []) {
      for (const { tag, value } of metrics) {
        totals.set(tag, (totals.get(tag) ?? 0) + value);
      }
    }
    return visibleSections
      .filter(({ metric }) => (totals.get(metric) ?? 0) > 0)
      .map(
        ({ metric, title }, index): DailySpendSeries => ({
          metric,
          name: title,
          color: (index % 8) + 1,
        }),
      );
  }, [dailySpend, visibleSections]);
  const [selectedDate, setSelectedDate] = useState<number | null>(null);
  // With a day selected in the chart, the rows show that day's usage and
  // spend.
  const selectedDay = useMemo(() => {
    if (
      !showDailySpend ||
      selectedDate === null ||
      pricedUsage.status !== "ready" ||
      dailySpend === undefined
    ) {
      return undefined;
    }
    const isSelected = ({ ds }: { ds: string }) =>
      toNumericUTC(ds) === selectedDate;
    if (!dailySpend.days.some(isSelected)) return undefined;
    return {
      date: selectedDate,
      summary: summarizeDailyUsageOn(
        pricedUsage.summaries.flatMap(({ days }) => days ?? []),
        new Date(selectedDate).toISOString().slice(0, 10),
      ),
      aiGatewayCost: aiGatewayCostByDay
        ?.filter(isSelected)
        .reduce((sum, { value }) => sum + value, 0),
      spend: new Map(
        dailySpend.days
          .find(isSelected)
          ?.metrics.map(({ tag, value }) => [tag, value]) ?? [],
      ),
    };
  }, [
    showDailySpend,
    selectedDate,
    pricedUsage,
    dailySpend,
    aiGatewayCostByDay,
  ]);
  // Each charted row's spend by day.
  const dailyTrends = useMemo(() => {
    if (pricedUsage.status !== "ready" || dailySpend === undefined) {
      return undefined;
    }
    // Days without usage or spend still take their place in the trend.
    const dates = [
      ...new Set([
        ...pricedUsage.summaries.flatMap(({ days }) =>
          (days ?? []).map(({ ds }) => ds),
        ),
        ...dailySpend.days.map(({ ds }) => ds),
      ]),
    ].sort();
    const spendByDay = new Map(
      dailySpend.days.map(({ ds, metrics }) => [ds, metrics]),
    );
    return new Map(
      dailySpendSeries.map(({ metric }) => [
        metric,
        dates.map((ds) =>
          (spendByDay.get(ds) ?? [])
            .filter(({ tag }) => tag === metric)
            .reduce((sum, { value }) => sum + value, 0),
        ),
      ]),
    );
  }, [pricedUsage, dailySpend, dailySpendSeries]);
  const summary = selectedDay ? selectedDay.summary : periodSummary;
  const aiGatewayCost = selectedDay
    ? selectedDay.aiGatewayCost
    : periodAiGatewayCost;
  const sharesTeamSpend =
    isFiltered &&
    pricing.status === "ready" &&
    hasIncludedUsage(pricing.periods.map(({ period }) => period));
  // Unfiltered current-period included usage comes from the plan's limits.
  // Filtered usage can't be compared with team-wide limits, so in every period
  // its included amounts are its share of the team's ledger, which needs the
  // per-period team usage that comes with priced usage.
  const ledgerPeriods = isFiltered
    ? pricedUsage.status === "ready" &&
      pricedUsage.summaries.every(({ teamSummary }) => teamSummary)
      ? pricedUsage.summaries
      : undefined
    : !isCurrentBillingPeriod && pricing.status === "ready"
      ? pricing.periods
      : undefined;
  const ledgerIncludedUsage = ledgerPeriods
    ? Object.fromEntries(
        visibleSections.map((section) => [
          section.metric,
          section.metric === "deploymentCount"
            ? undefined
            : getIncludedUsage(ledgerPeriods, section.metric),
        ]),
      )
    : undefined;
  const ledgerHasIncludedUsage =
    ledgerIncludedUsage !== undefined &&
    Object.values(ledgerIncludedUsage).some(
      (usage) => usage !== undefined && usage > 0,
    );
  // Without recorded consumption, as when a full discount means the allowance
  // is never drawn down, the ledger can't say what was included. In the current
  // period, filtered usage also follows the team view, which shows the Included
  // column only for subscriptions.
  const showLedgerIncluded =
    ledgerHasIncludedUsage && (!isCurrentBillingPeriod || hasSubscription);
  // The included allowance applies to the whole period, so a single day shows
  // only its usage.
  const showIncluded =
    !selectedDay && ((hasSubscription && !isFiltered) || showLedgerIncluded);
  const showIncludedLimits =
    !selectedDay && showEntitlements && isCurrentBillingPeriod;

  // Filtered included usage comes from per-period usage, so the Included
  // column waits for it too.
  const includedUsagePending =
    isFiltered &&
    pricing.status === "ready" &&
    pricedUsage.status === "loading";
  const layoutDecided =
    !subscriptionLoading &&
    (!dashboardShowCashUsage ||
      (pricing.status !== "loading" && !includedUsagePending));
  const [settledColumns, setSettledColumns] = useState<{
    showIncluded: boolean;
    showSpend: boolean;
  }>();
  if (
    layoutDecided &&
    (settledColumns?.showIncluded !== showIncluded ||
      settledColumns?.showSpend !== showSpend)
  ) {
    setSettledColumns({ showIncluded, showSpend });
  }
  const columns = (!layoutDecided && settledColumns) || {
    showIncluded,
    showSpend,
  };
  const gridColumns = showDailySpend
    ? columns.showIncluded
      ? columns.showSpend
        ? "grid-cols-[4fr_3fr_2fr_5rem_2fr_auto] sm:grid-cols-[4fr_3fr_3fr_5rem_2fr_auto]"
        : "grid-cols-[4fr_3fr_2fr_5rem_auto] sm:grid-cols-[4fr_3fr_3fr_5rem_auto]"
      : columns.showSpend
        ? "grid-cols-[5fr_4fr_5rem_2fr_auto]"
        : "grid-cols-[5fr_4fr_5rem_auto]"
    : columns.showIncluded
      ? columns.showSpend
        ? "grid-cols-[4fr_3fr_2fr_2fr_auto] sm:grid-cols-[4fr_3fr_3fr_2fr_auto]"
        : "grid-cols-[4fr_3fr_2fr_auto] sm:grid-cols-[4fr_3fr_3fr_auto]"
      : columns.showSpend
        ? "grid-cols-[5fr_4fr_2fr_auto]"
        : "grid-cols-[5fr_4fr_auto]";

  // Deployment counts live on the summary rows but are team-wide (the gauge has
  // no project/component dimension we filter on), so sum across every row.
  const deploymentCount = summary
    ? summary.reduce((sum, row) => sum + row.deploymentCount, 0)
    : undefined;
  const pausedDeploymentCount = summary
    ? summary.reduce((sum, row) => sum + row.pausedDeploymentCount, 0)
    : undefined;
  const idleDeploymentCount = summary
    ? summary.reduce((sum, row) => sum + row.idleDeploymentCount, 0)
    : undefined;

  // Aggregate usage rows by summing each metric in activeSections.
  const aggregateRows = (rows: UsageSummaryRow[]) =>
    rows.reduce(
      (acc, row) => {
        for (const section of activeSections) {
          if (section.metric === "deploymentCount") continue;
          // Comes from its own query, not the summary rows.
          if (section.metric === "aiGatewayCost") continue;
          let value: number;
          if (section.metric === "compute") {
            value =
              row.queryMutationCompute +
              row.actionComputeUser +
              row.actionComputeNode;
          } else if (section.metric === "actionCompute") {
            value = row.actionComputeConvex + row.actionComputeNode;
          } else {
            value = row[section.metric];
          }
          acc[section.metric] = (acc[section.metric] || 0) + value;
        }
        return acc;
      },
      {} as Record<string, number>,
    );

  // Aggregate across deployment classes and regions
  const aggregated = summary ? aggregateRows(summary) : undefined;

  // Apply the team-wide deployment count to the aggregate.
  if (aggregated && deploymentCount !== undefined) {
    aggregated.deploymentCount = deploymentCount;
  }
  if (aggregated && aiGatewayCost !== undefined) {
    aggregated.aiGatewayCost = aiGatewayCost;
  }

  const sectionToRoute = isBusinessPlan
    ? BUSINESS_METRIC_TO_SECTION
    : SELF_SERVE_METRIC_TO_SECTION;

  return (
    <Sheet
      className="animate-fadeInFromLoading overflow-hidden"
      padding={false}
    >
      {showDailySpend && (
        <>
          <div className="flex flex-wrap items-center gap-2 border-b bg-background-secondary px-4 py-2 [&>h3]:mr-auto">
            <h3 className="py-2">Usage Breakdown</h3>
            {usageCsvExport && exportButton}
          </div>
          <div className="border-b px-4 pt-4 pb-2">
            <UsageCsvExportContext.Provider value={registerCsvExport}>
              <DailySpendChart
                spend={dailySpend}
                error={
                  !!error ||
                  pricing.status === "error" ||
                  pricedUsage.status === "error"
                }
                series={dailySpendSeries}
                selectedDate={selectedDay?.date ?? null}
                setSelectedDate={setSelectedDate}
                unavailable={visibleSections
                  .filter(({ metric }) =>
                    dailySpend?.unavailable.includes(metric),
                  )
                  .map(({ title }) => title)}
              />
            </UsageCsvExportContext.Provider>
          </div>
        </>
      )}
      {/* Rows are subgrids of one shared grid, so a wide value in any row
          widens its column for every row instead of shifting just its own.
          Safari keeps auto-sized rows at their old height when the viewport
          shrinks and their subgrid cells wrap; min-content rows resize. */}
      <div
        className={cn(
          "grid auto-rows-min gap-x-2 gap-y-1 overflow-x-clip",
          gridColumns,
        )}
      >
        <div className="col-span-full grid grid-cols-subgrid items-center rounded-t border-b px-4 py-2 text-sm text-content-secondary">
          {showDailySpend ? (
            <div className="flex items-center gap-2">
              <span className="size-2.5 shrink-0" />
              Resource
            </div>
          ) : (
            <div>Resource</div>
          )}
          <div>
            {columns.showIncluded ? (
              <LabelWithTip
                label="Included"
                tip={
                  isFiltered
                    ? "This selection's share of the usage within the included limits of your plan. Included usage is shared across the team, so it is split in proportion to usage in each deployment class and region."
                    : "The amount of usage used within the included limits of your plan."
                }
                hideTipOnMobile
              />
            ) : (
              "Usage"
            )}
          </div>
          {columns.showIncluded && (
            <LabelWithTip
              label="On-demand"
              tip="Usage beyond your plan's included limits."
              hideTipOnMobile
            />
          )}
          {showDailySpend && <div />}
          {columns.showSpend && (
            <LabelWithTip
              label="Spend"
              tip={
                sharesTeamSpend
                  ? "Included usage is shared across the team, so filtered usage is credited with a share of it in proportion to its usage in each deployment class and region. Storage metrics show estimated monthly prices based on the most recent usage in the selected period."
                  : "Usage is rounded up to the nearest whole unit before calculating spend. Storage and deployment metrics show estimated monthly prices based on the most recent usage in the selected period."
              }
            />
          )}
          <span className="invisible flex items-center gap-1 text-xs">
            {!showDailySpend && (
              <span className="hidden whitespace-nowrap sm:inline">
                View breakdown by day
              </span>
            )}
            <ChevronRightIcon className="size-4" />
          </span>
        </div>
        {error ? (
          <PlanSummaryError />
        ) : !aggregated || !layoutDecided ? (
          visibleSections.map((section) => (
            <div
              key={section.metric}
              className={cn(
                "col-span-full grid grid-cols-subgrid items-center px-4",
                showDailySpend ? "min-h-8 py-1" : "min-h-10 py-2",
              )}
            >
              <div className="flex items-center gap-2">
                {showDailySpend && <span className="size-2.5 shrink-0" />}
                <UsageSkeletonBlock className="h-4 w-32" />
              </div>
              <UsageSkeletonBlock className="h-4 w-16" />
              {columns.showIncluded && (
                <UsageSkeletonBlock className="h-4 w-12" />
              )}
              {showDailySpend && <span />}
              {columns.showSpend && <UsageSkeletonBlock className="h-4 w-12" />}
              <span className="size-4" />
            </div>
          ))
        ) : (
          visibleSections.map((section, index) => {
            const sectionId = sectionToRoute[section.metric];
            const { section: _s, tab: _t, ...restQuery } = router.query;
            const linkQuery = sectionId
              ? { ...restQuery, section: sectionId }
              : restQuery;
            const linkHref = { pathname: router.pathname, query: linkQuery };

            const metric = aggregated[section.metric] ?? 0;
            const aiCostFailed =
              section.metric === "aiGatewayCost" &&
              aiGatewayCostError !== undefined;
            const aiCostPending =
              section.metric === "aiGatewayCost" &&
              aiGatewayCost === undefined &&
              !aiCostFailed;
            const entitlement =
              section.entitlement && entitlements
                ? entitlements[section.entitlement]
                : undefined;

            const recordedIncluded = ledgerIncludedUsage?.[section.metric];
            // Orb rounds some metrics up to whole units before drawing on the
            // allowance, so the ledger can record more than was used.
            const ledgerIncluded =
              recordedIncluded === undefined
                ? undefined
                : Math.min(recordedIncluded, metric);
            const includedAmount = section.allOnDemand
              ? 0
              : showLedgerIncluded
                ? ledgerIncluded
                : entitlement !== undefined
                  ? Math.min(metric, entitlement)
                  : undefined;
            const onDemandAmount =
              metric !== undefined && includedAmount !== undefined
                ? Math.max(0, metric - includedAmount)
                : undefined;

            const displayedUsage =
              showIncluded &&
              (showLedgerIncluded || !section.noOnDemand) &&
              includedAmount !== undefined
                ? includedAmount
                : metric;

            // Deployment counts are only recorded team-wide, so they have no
            // value for filtered usage.
            const unavailableWhenFiltered =
              isFiltered && section.metric === "deploymentCount";
            const unpricedWithoutUsage =
              section.metric === "auditLogBandwidth" &&
              metric === 0 &&
              pricing.status === "ready" &&
              !pricing.periods.every(({ period }) =>
                isPriced([period], section.metric),
              );
            const isGauge = isGaugeMetric(section.metric);
            // Unfiltered gauges price the whole-range summary at the latest
            // prices. Filtered gauges price the latest period's usage instead,
            // which comes with the team-wide usage their share is taken of.
            const usesPricedUsage =
              section.metric !== "aiGatewayCost" && (!isGauge || isFiltered);
            const pricedSummaryFailed =
              usesPricedUsage && pricedUsage.status === "error";
            const pricedSummaryPending =
              usesPricedUsage && pricedUsage.status === "loading";
            const latestPricedUsage =
              pricedUsage.status === "ready"
                ? pricedUsage.summaries.at(-1)
                : undefined;

            const spend =
              showSpend &&
              pricing.status === "ready" &&
              !unavailableWhenFiltered
                ? // AI Gateway spend is shown at cost; percentage discounts
                  // don't apply to it.
                  section.metric === "aiGatewayCost"
                  ? aiCostFailed || aiGatewayCost === undefined
                    ? undefined
                    : {
                        amount: aiGatewayCost,
                        includedAmount: 0,
                        missingDimensions: [],
                      }
                  : selectedDay
                    ? {
                        amount: selectedDay.spend.get(section.metric) ?? 0,
                        includedAmount: 0,
                        missingDimensions: [],
                      }
                    : isGauge && !isFiltered
                      ? getUsageSpend(
                          summary,
                          section.metric,
                          pricing.periods.at(-1)?.period,
                        )
                      : isGauge
                        ? getUsageSpend(
                            latestPricedUsage?.summary,
                            section.metric,
                            latestPricedUsage?.period,
                            latestPricedUsage?.teamSummary,
                          )
                        : pricedUsage.status === "ready"
                          ? getMultiPeriodUsageSpend(
                              pricedUsage.summaries,
                              section.metric,
                            )
                          : undefined
                : undefined;

            return (
              <div
                key={index}
                className={cn(
                  "group relative col-span-full grid grid-cols-subgrid items-center rounded-sm px-4 text-left transition-colors focus-within:bg-background-primary hover:bg-background-primary",
                  showDailySpend ? "min-h-8 py-1" : "min-h-10 py-2",
                )}
              >
                {showDailySpend ? (
                  <div className="flex items-center gap-2">
                    <SeriesDot
                      series={dailySpendSeries.find(
                        ({ metric }) => metric === section.metric,
                      )}
                      noUsage={metric === 0 && !aiCostPending && !aiCostFailed}
                      monthly={
                        isGaugeMetric(section.metric)
                          ? section.metric === "deploymentCount"
                            ? "Deployment"
                            : "Storage"
                          : undefined
                      }
                    />
                    <LabelWithTip
                      label={section.title}
                      tip={section.detail}
                      hideTipOnMobile
                      className="animate-fadeInFromLoading text-sm"
                    />
                  </div>
                ) : (
                  <LabelWithTip
                    label={section.title}
                    tip={section.detail}
                    hideTipOnMobile
                    className="animate-fadeInFromLoading text-sm"
                  />
                )}
                <div className="flex animate-fadeInFromLoading items-center gap-2">
                  {showIncludedLimits &&
                    (entitlement !== undefined ? (
                      <Tooltip
                        aria-label={`${section.title} included usage`}
                        side="bottom"
                        tip={`Your team has used ${(100 * (displayedUsage / entitlement)).toFixed(2)}% of the included amount of ${section.title}.`}
                        className="relative z-10 flex items-center rounded-sm focus-visible:ring-2 focus-visible:ring-border-selected"
                      >
                        <Donut current={displayedUsage} max={entitlement} />
                      </Tooltip>
                    ) : (
                      // Keep values without an included limit aligned with
                      // the gauged ones.
                      <div className="hidden size-6 shrink-0 sm:block" />
                    ))}
                  <div>
                    {unavailableWhenFiltered ||
                    (showIncluded &&
                      (section.allOnDemand ||
                        (showLedgerIncluded &&
                          includedAmount === undefined &&
                          section.metric !== "deploymentCount"))) ? (
                      <EmptyValue />
                    ) : aiCostFailed ? (
                      <span className="text-content-secondary">
                        Unavailable
                      </span>
                    ) : aiCostPending ? (
                      <Loading fullHeight={false} className="h-4 w-16" />
                    ) : showIncluded &&
                      displayedUsage === 0 &&
                      !(showIncludedLimits && entitlement !== undefined) ? (
                      // "0 / limit" reads fine next to a cap, but a bare zero
                      // looks like missing data.
                      <EmptyValue />
                    ) : (
                      <span>
                        {section.format(displayedUsage)}
                        {section.suffix &&
                          (!showIncludedLimits ? ` ${section.suffix}` : "")}
                      </span>
                    )}
                    {showIncludedLimits &&
                      entitlement !== undefined &&
                      !unavailableWhenFiltered && (
                        <span>
                          {" "}
                          / {section.format(entitlement)}
                          {section.suffix ? ` ${section.suffix}` : ""}
                        </span>
                      )}
                    {section.metric === "deploymentCount" &&
                      !unavailableWhenFiltered &&
                      isBusinessPlan &&
                      pausedDeploymentCount !== undefined &&
                      idleDeploymentCount !== undefined && (
                        <span className="text-content-secondary">
                          {" "}
                          (
                          {formatNumberCompact(
                            Math.max(
                              displayedUsage -
                                pausedDeploymentCount -
                                idleDeploymentCount,
                              0,
                            ),
                          )}{" "}
                          active · {formatNumberCompact(idleDeploymentCount)}{" "}
                          idle · {formatNumberCompact(pausedDeploymentCount)}{" "}
                          paused)
                        </span>
                      )}
                  </div>
                </div>
                {showIncluded && (
                  <div className="animate-fadeInFromLoading">
                    {section.metric === "deploymentCount" ? (
                      <EmptyValue />
                    ) : section.allOnDemand ? (
                      aiCostFailed ? (
                        <span className="text-content-secondary">
                          Unavailable
                        </span>
                      ) : aiCostPending ? (
                        <Loading fullHeight={false} className="h-4 w-16" />
                      ) : (
                        // The whole amount bills on demand, so it is not an
                        // increment over an included amount.
                        `${section.format(metric)}${section.suffix ? ` ${section.suffix}` : ""}`
                      )
                    ) : section.noOnDemand ||
                      onDemandAmount === undefined ? null : onDemandAmount ===
                      0 ? (
                      <EmptyValue />
                    ) : (
                      `+${section.format(onDemandAmount)}${section.suffix ? ` ${section.suffix}` : ""}`
                    )}
                  </div>
                )}
                {showDailySpend && (
                  <div className="animate-fadeInFromLoading">
                    {!unavailableWhenFiltered && (
                      <Trend
                        values={dailyTrends?.get(section.metric)}
                        series={dailySpendSeries.find(
                          ({ metric }) => metric === section.metric,
                        )}
                      />
                    )}
                  </div>
                )}
                {showSpend && (
                  <div className="animate-fadeInFromLoading tabular-nums">
                    {unavailableWhenFiltered ||
                    section.noOnDemand ||
                    unpricedWithoutUsage ||
                    (selectedDay &&
                      (isGauge ||
                        dailySpend?.unavailable.includes(section.metric))) ? (
                      <EmptyValue />
                    ) : aiCostFailed || pricedSummaryFailed ? (
                      <span className="text-content-secondary">
                        Unavailable
                      </span>
                    ) : pricing.status === "loading" ||
                      aiCostPending ||
                      pricedSummaryPending ? (
                      <Loading fullHeight={false} className="h-4 w-16" />
                    ) : (
                      <SpendValue
                        spend={spend}
                        sectionTitle={section.title}
                        estimatedMonthly={isGauge}
                        reportUnavailable={
                          pricing.status === "ready" &&
                          section.metric !== "aiGatewayCost"
                        }
                      />
                    )}
                  </div>
                )}
                <Link
                  href={linkHref}
                  shallow
                  aria-label={`View ${section.title} breakdown by day`}
                  className={cn(
                    "flex items-center gap-1 text-xs group-hover:text-content-primary after:absolute after:inset-0 after:rounded-sm focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-border-selected",
                    showDailySpend
                      ? "text-content-tertiary"
                      : "text-content-secondary",
                  )}
                >
                  {!showDailySpend && (
                    <span className="hidden whitespace-nowrap opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 sm:inline">
                      View breakdown by day
                    </span>
                  )}
                  <ChevronRightIcon className="size-4" />
                </Link>
              </div>
            );
          })
        )}
      </div>
    </Sheet>
  );
}

// The chart leaves out monthly-billed metrics, so they're grouped last:
// storage, then deployments.
function sortMonthlyBilledLast(sections: Section[]): Section[] {
  return sortBy(sections, ({ metric }) =>
    !isGaugeMetric(metric) ? 0 : metric === "deploymentCount" ? 2 : 1,
  );
}

// The row's color in the spend chart. Rows that aren't charted because they
// have no usage or bill monthly get a hollow circle. Other rows without spend
// keep the space so labels stay aligned.
function SeriesDot({
  series,
  noUsage,
  monthly,
}: {
  series?: DailySpendSeries;
  noUsage: boolean;
  monthly?: "Storage" | "Deployment";
}) {
  if (noUsage || monthly) {
    return (
      <Tooltip
        tip={
          noUsage
            ? "No usage in this period."
            : `${monthly} cost estimates aren't reflected in the chart.`
        }
        side="right"
        className="relative z-10 flex rounded-full focus-visible:ring-2 focus-visible:ring-border-selected"
      >
        <span className="size-2.5 shrink-0 rounded-full border border-content-tertiary" />
      </Tooltip>
    );
  }
  if (!series) {
    return <span className="size-2.5 shrink-0" />;
  }
  return (
    <span
      className="size-2.5 shrink-0 rounded-full"
      style={{ background: `var(--color-chart-line-${series.color})` }}
    />
  );
}

// Rows without a series in the chart have no trend.
function Trend({
  values,
  series,
}: {
  values: number[] | undefined;
  series: DailySpendSeries | undefined;
}) {
  if (values === undefined || series === undefined) return null;
  return (
    <div style={{ color: `var(--color-chart-line-${series.color})` }}>
      <Sparklines
        data={values}
        width={64}
        height={20}
        svgWidth={64}
        svgHeight={20}
        margin={2}
        min={0}
      >
        <SparklinesCurve
          color="currentColor"
          style={{ fill: "none", strokeWidth: 1.5 }}
        />
      </Sparklines>
    </div>
  );
}

// Fills cells with no value to show (zero, not applicable, or missing
// billing information) so the table doesn't read as missing data.
function EmptyValue() {
  return <span className="text-content-secondary">—</span>;
}

function SpendValue({
  spend,
  sectionTitle,
  reportUnavailable,
  estimatedMonthly,
}: {
  spend: UsageSpend | undefined;
  sectionTitle: string;
  reportUnavailable: boolean;
  estimatedMonthly: boolean;
}) {
  const missingDimensions = spend?.missingDimensions.join(", ");
  const missingBillingInformation =
    spend === undefined
      ? reportUnavailable
      : spend.missingDimensions.length > 0;

  useEffect(() => {
    if (missingBillingInformation) {
      captureException(
        new Error(
          `Spend unavailable: missing billing information for ${sectionTitle}`,
        ),
        { extra: { sectionTitle, missingDimensions } },
      );
    }
  }, [missingBillingInformation, sectionTitle, missingDimensions]);

  if (spend === undefined || spend.missingDimensions.length > 0) {
    return <EmptyValue />;
  }

  return (
    <span className="whitespace-nowrap">
      {formatSpend(Math.max(0, spend.amount - spend.includedAmount))}
      {estimatedMonthly && (
        <span className="ml-1 text-content-secondary">/ month</span>
      )}
    </span>
  );
}

function PlanSummaryError() {
  return (
    <div className="col-span-full flex h-56 flex-col items-center justify-center p-4 text-center">
      <CrossCircledIcon className="size-6 text-content-error" />
      <h5 className="mt-2">Error fetching Usage summary data</h5>
      <p className="mt-1 text-sm text-content-secondary">
        An error occurred while fetching usage summary data. Please try again
        later.
      </p>
    </div>
  );
}

// The help icon trails the label's last word as inline content, so a label
// that wraps keeps the icon at the end of its last line.
function LabelWithTip({
  label,
  tip,
  hideTipOnMobile = false,
  className,
}: {
  label: string;
  tip?: ReactNode;
  hideTipOnMobile?: boolean;
  className?: string;
}) {
  if (tip === null || tip === undefined) {
    return <p className={className}>{label}</p>;
  }
  const lastWordStart = label.lastIndexOf(" ") + 1;
  return (
    <p className={className}>
      {label.slice(0, lastWordStart)}
      <span className="whitespace-nowrap">
        {label.slice(lastWordStart)}
        <HelpTooltip
          aria-label={`${label} details`}
          tipSide="right"
          className={cn(
            "relative z-10 ml-1 inline-flex align-[-0.125em]",
            hideTipOnMobile && "hidden sm:inline-flex",
          )}
        >
          {tip}
        </HelpTooltip>
      </span>
    </p>
  );
}
