import { DailyMetricByTable } from "hooks/usageMetrics";
import { useMemo } from "react";
import { useProjectById } from "api/projects";
import { QuantityType } from "./lib/formatQuantity";
import { REST_SERIES, UsageBySeriesChart } from "./UsageBySeriesChart";

const SERIES_SEPARATOR = "\u0000";

// Component to render "ProjectName / tableName"
function TableDisplayName({ series }: { series: string }) {
  const [projectIdField, tableName] = series.split(SERIES_SEPARATOR);
  const projectId = series === REST_SERIES ? undefined : Number(projectIdField);
  const { project, isLoading } = useProjectById(projectId);

  if (projectId === undefined) {
    return <>All other tables</>;
  }

  if (isLoading) {
    return (
      <span className="inline-block h-4 w-32 animate-pulse rounded-sm bg-content-tertiary" />
    );
  }

  const projectName = project?.name ? (
    project.name
  ) : (
    <span className="opacity-70">Deleted Project ({projectId})</span>
  );

  return (
    <>
      {projectName} / {tableName}
    </>
  );
}

const TABLE_CSV_PIVOT_HEADERS = ["Project", "Table"];

function useTableCsvPivotValues(series: string) {
  const [projectIdField, tableName] = series.split(SERIES_SEPARATOR);
  const projectId = series === REST_SERIES ? undefined : Number(projectIdField);
  const { project, isLoading } = useProjectById(projectId);
  if (isLoading) {
    return undefined;
  }
  return projectId === undefined
    ? ["", "All other tables"]
    : [project?.name ?? `Deleted Project (${projectId})`, tableName];
}

export function UsageByTableChart({
  rows,
  quantityType = "unit",
  isGauge = false,
  selectedDate,
  setSelectedDate,
}: {
  rows: DailyMetricByTable[];
  quantityType?: QuantityType;
  /** If true, total shows the most recent day's value instead of summing all days */
  isGauge?: boolean;
  selectedDate: number | null;
  setSelectedDate: (date: number | null) => void;
}) {
  const seriesRows = useMemo(
    () =>
      rows.map((row) => ({
        ds: row.ds,
        series:
          row.projectId === "_rest" && row.tableName === "_rest"
            ? REST_SERIES
            : [row.projectId, row.tableName].join(SERIES_SEPARATOR),
        value: row.value,
      })),
    [rows],
  );
  return (
    <UsageBySeriesChart
      rows={seriesRows}
      quantityType={quantityType}
      isGauge={isGauge}
      selectedDate={selectedDate}
      setSelectedDate={setSelectedDate}
      SeriesLabel={TableDisplayName}
      csvPivotHeaders={TABLE_CSV_PIVOT_HEADERS}
      useCsvPivotValues={useTableCsvPivotValues}
      seriesHeader="Table"
    />
  );
}
