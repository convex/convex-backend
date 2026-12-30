import React, { JSX, useContext } from "react";
import { cn } from "@ui/cn";
import { ChevronDownIcon } from "@radix-ui/react-icons";
import { SchedulerStatus } from "@common/elements/SchedulerStatus";
import { FunctionCalls } from "@common/features/health/components/FunctionCalls";
import { FailureRate } from "@common/features/health/components/FailureRate";
import { CacheHitRate } from "@common/features/health/components/CacheHitRate";
import { DeploymentPageTitle } from "@common/elements/DeploymentPageTitle";
import { PageContent } from "@common/elements/PageContent";
import { useConcurrencyStatus } from "@common/features/health/components/ConcurrencyStatus";
import {
  healthSectionElementId,
  useHealthSectionOpen,
} from "@common/features/health/sections";
import { HealthCard } from "@common/elements/HealthCard";
import { ChartForFunctionRate } from "@common/features/health/components/ChartForFunctionRate";
import { DeploymentSummary } from "@common/features/health/components/DeploymentSummary";
import { SubscriptionInvalidations } from "@common/features/health/components/SubscriptionInvalidations";
import { ActiveSubscriptions } from "@common/features/health/components/ActiveSubscriptions";
import {
  ACTIVE_SUBSCRIPTIONS_CHART_ID,
  ActiveSubscriptionsSummary,
} from "@common/features/health/components/ActiveSubscriptionsSummary";
import { PlatformDeploymentResponse } from "@convex-dev/platform/managementApi";
import { Sheet } from "@ui/Sheet";
import {
  DeploymentInfoContext,
  PermissionsContext,
} from "@common/lib/deploymentContext";
import { NoPermissionMessage } from "@common/elements/NoPermissionMessage";
import type { ChartData } from "@common/lib/charts/types";
import {
  ChartViewMenu,
  STACKABLE_VIEW_OPTIONS,
  type StackableView,
  useChartView,
} from "@common/features/health/components/ChartViewMenu";

export function HealthView({
  header,
  PageWrapper,
  PagesWrapper,
  deployment,
  teamSlug,
  projectSlug,
  lastBackupTime,
  teamMembers,
  regions,
  summaryCards,
}: {
  header: JSX.Element;
  PageWrapper: React.FC<{ children: React.ReactNode }>;
  PagesWrapper: React.FC<{ children: React.ReactNode }>;
  deployment?: PlatformDeploymentResponse;
  teamSlug?: string;
  projectSlug?: string;
  lastBackupTime?: number | null;
  teamMembers?: Array<{ id: number; name?: string | null; email: string }>;
  regions?: Array<{ name: string; displayName: string }>;
  summaryCards?: React.ReactNode;
}) {
  const { useIsOperationAllowed } = useContext(PermissionsContext);
  const canViewMetrics = useIsOperationAllowed("ViewMetrics");
  const { activeSubscriptionsEnabled } = useContext(DeploymentInfoContext);

  const {
    closedDescription: concurrencyClosedDescription,
    lag,
    running,
    queued,
  } = useConcurrencyStatus(canViewMetrics, activeSubscriptionsEnabled ? 5 : 4);

  return (
    <PageContent>
      <DeploymentPageTitle title="Health" />
      <div className="flex max-h-full max-w-full flex-col overflow-hidden pt-2">
        {header}
        <PagesWrapper>
          <PageWrapper>
            <div>
              {deployment && teamSlug && projectSlug && (
                <DisclosureSection id="summary" title="Summary" defaultOpen>
                  <div className="@container">
                    <div className="flex flex-col gap-4 lg:flex-row">
                      <DeploymentSummary
                        deployment={deployment}
                        teamSlug={teamSlug}
                        projectSlug={projectSlug}
                        lastBackupTime={lastBackupTime}
                        teamMembers={teamMembers}
                        regions={regions}
                        showDeployProgress
                      />
                      <div className="flex gap-4 lg:@max-[72rem]:flex-col lg:@max-[72rem]:gap-2">
                        {canViewMetrics && activeSubscriptionsEnabled && (
                          <ActiveSubscriptionsSummary />
                        )}
                        {summaryCards}
                      </div>
                    </div>
                  </div>
                </DisclosureSection>
              )}

              <DisclosureSection
                id="function-calls"
                title="Functions"
                defaultOpen
                closedDescription={
                  <span className="text-xs text-content-secondary">
                    3 charts
                  </span>
                }
              >
                {canViewMetrics ? (
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                    <FunctionCalls />
                    <FailureRate />
                    <CacheHitRate />
                  </div>
                ) : (
                  <Sheet className="max-w-3xl py-12">
                    <NoPermissionMessage
                      message="You do not have permission to view metrics."
                      missingPermission="deployment:metrics:view"
                    />
                  </Sheet>
                )}
              </DisclosureSection>

              <DisclosureSection
                id="concurrency"
                title="Concurrency"
                defaultOpen={false}
                closedDescription={concurrencyClosedDescription}
              >
                {canViewMetrics ? (
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                    <SchedulerStatus lag={lag} />
                    <ConcurrencyCard
                      title="Running Functions"
                      tip="The maximum number of concurrently running functions in a given minute. This includes system functions used to power the Convex Dashboard."
                      chartData={running}
                      chart="running-functions"
                      label="Running functions by type"
                    />
                    <ConcurrencyCard
                      title="Queued Functions"
                      tip="The maximum number of functions waiting to be ran in a given minute. Functions are queued when the concurrency limit has been reached. If a function is queued for too long, it will discarded."
                      chartData={queued}
                      chart="queued-functions"
                      label="Queued functions by type"
                    />
                    {activeSubscriptionsEnabled && (
                      <div
                        id={ACTIVE_SUBSCRIPTIONS_CHART_ID}
                        className="flex scroll-mt-12"
                      >
                        <ActiveSubscriptions />
                      </div>
                    )}
                    <SubscriptionInvalidations />
                  </div>
                ) : (
                  <Sheet className="max-w-3xl py-12">
                    <NoPermissionMessage
                      message="You do not have permission to view metrics."
                      missingPermission="deployment:metrics:view"
                    />
                  </Sheet>
                )}
              </DisclosureSection>
            </div>
          </PageWrapper>
        </PagesWrapper>
      </div>
    </PageContent>
  );
}

export function DisclosureSection({
  id,
  title,
  defaultOpen = true,
  children,
  closedDescription,
}: {
  id: string;
  title: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
  closedDescription?: React.ReactNode;
}) {
  const [isOpen, setIsOpen] = useHealthSectionOpen(id, defaultOpen);

  return (
    <div id={healthSectionElementId(id)}>
      <h4
        className={cn(
          "sticky top-0 z-10 bg-background-primary/70 backdrop-blur-[2px]",
          !isOpen && "border-b",
        )}
      >
        {/* eslint-disable-next-line react/forbid-elements -- Using native button for disclosure heading to avoid Button component styling */}
        <button
          type="button"
          onClick={() => setIsOpen(!isOpen)}
          className={cn(
            "-mx-2 my-1.5 flex flex-wrap items-center gap-2 rounded-full py-1.5 pl-2 text-left font-normal transition-colors hover:bg-background-tertiary",
            // The smaller closed description reads as cramped against the round
            // cap with the same padding the title gets.
            isOpen ? "pr-2" : "pr-3",
          )}
        >
          <ChevronDownIcon
            className={cn(
              "size-4 text-content-secondary transition-transform",
              isOpen && "rotate-180",
            )}
          />
          <span className="font-semibold text-content-primary">{title} </span>
          {!isOpen && <span className="font-normal">{closedDescription}</span>}
        </button>
      </h4>
      {isOpen && <div>{children}</div>}
    </div>
  );
}

function ConcurrencyCard({
  title,
  tip,
  chartData,
  chart,
  label,
}: {
  title: string;
  tip: string;
  chartData: ChartData | null | undefined;
  /** Names the chart in local storage and analytics. */
  chart: string;
  label: string;
}) {
  const [view, setView] = useChartView<StackableView>(chart, "lineChart");
  return (
    <HealthCard
      title={title}
      tip={tip}
      action={
        <ChartViewMenu
          label={`${title} display options`}
          options={STACKABLE_VIEW_OPTIONS}
          value={view}
          onChange={setView}
        />
      }
    >
      <ChartForFunctionRate
        chartData={chartData}
        kind="functionConcurrency"
        label={label}
        stacked={view === "stackedArea"}
      />
    </HealthCard>
  );
}
