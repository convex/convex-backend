import { Insight } from "api/insights";
import { SummaryCard } from "@common/features/health/components/SummaryCard";
import {
  healthSectionElementId,
  useScrollToHealthSection,
} from "@common/features/health/sections";
import { InsightSeverityCounts } from "./SmallInsightsSummary";

export function InsightsCountSummary({
  insights,
}: {
  insights: Insight[] | undefined;
}) {
  const scrollToInsights = useScrollToHealthSection(
    "insights",
    healthSectionElementId("insights"),
  );
  return (
    <SummaryCard
      title="Insights"
      tip="Issues found in this deployment's functions over the last 72 hours."
      count={insights?.length}
      actionLabel="Show Insights"
      onClick={scrollToInsights}
      footer={
        <div className="relative -mb-1 flex min-h-4 justify-center gap-2 text-xs text-content-secondary lg:@max-[72rem]:mb-0">
          {insights && <InsightSeverityCounts insights={insights} />}
        </div>
      }
    />
  );
}
