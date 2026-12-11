import {
  DailyMetricByProject,
  DailyPerTagMetricsByProject,
} from "hooks/usageMetrics";
import { ReactNode, useMemo } from "react";
import sumBy from "lodash/sumBy";
import { TeamResponse } from "generatedApi";
import { useProjectById } from "api/projects";
import { QuantityType } from "./lib/formatQuantity";
import { REST_SERIES, UsageBySeriesChart } from "./UsageBySeriesChart";

// Component to render a single project name (can call hooks)
function ProjectName({ projectId }: { projectId: number | string }) {
  const { project, isLoading } = useProjectById(
    projectId === "_rest" ? undefined : (projectId as number),
  );

  if (projectId === "_rest") {
    return <>All other projects</>;
  }

  if (isLoading) {
    return (
      <span className="inline-block h-4 w-32 animate-pulse rounded-sm bg-content-tertiary" />
    );
  }

  return project?.name ? (
    project.name
  ) : (
    <span className="opacity-70">Deleted Project ({projectId})</span>
  );
}

function ProjectSeriesLabel({ series }: { series: string }) {
  return (
    <ProjectName
      projectId={series === REST_SERIES ? REST_SERIES : Number(series)}
    />
  );
}

const PROJECT_CSV_PIVOT_HEADERS = ["Project"];

function useProjectCsvPivotValues(series: string) {
  const projectId = series === REST_SERIES ? undefined : Number(series);
  const { project, isLoading } = useProjectById(projectId);
  if (isLoading) {
    return undefined;
  }
  return [
    projectId === undefined
      ? "All other projects"
      : (project?.name ?? `Deleted Project (${projectId})`),
  ];
}

export function UsageByProjectChart({
  rows,
  quantityType = "unit",
  isGauge = false,
  selectedDate,
  setSelectedDate,
  projectAction,
}: {
  rows: DailyPerTagMetricsByProject[] | DailyMetricByProject[];
  quantityType?: QuantityType;
  /** If true, total shows the most recent day's value instead of summing all days */
  isGauge?: boolean;
  team?: TeamResponse;
  selectedDate: number | null;
  setSelectedDate: (date: number | null) => void;
  /** Rendered after a project's name in the legend; not rendered for the rest of the projects. */
  projectAction?: (projectId: number) => ReactNode;
}) {
  const seriesRows = useMemo(
    () =>
      (rows as Array<DailyPerTagMetricsByProject | DailyMetricByProject>).map(
        (row) => ({
          ds: row.ds,
          series: String(row.projectId),
          value:
            "metrics" in row ? sumBy(row.metrics, (m) => m.value) : row.value,
        }),
      ),
    [rows],
  );
  return (
    <UsageBySeriesChart
      rows={seriesRows}
      quantityType={quantityType}
      isGauge={isGauge}
      selectedDate={selectedDate}
      setSelectedDate={setSelectedDate}
      SeriesLabel={ProjectSeriesLabel}
      csvPivotHeaders={PROJECT_CSV_PIVOT_HEADERS}
      useCsvPivotValues={useProjectCsvPivotValues}
      seriesHeader="Project"
      seriesAction={
        projectAction &&
        ((series) =>
          series === REST_SERIES ? null : projectAction(Number(series)))
      }
    />
  );
}
