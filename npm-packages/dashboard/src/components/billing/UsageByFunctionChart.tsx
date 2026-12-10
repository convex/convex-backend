import { useMemo, useState } from "react";
import {
  ChevronDownIcon,
  QuestionMarkCircledIcon,
} from "@radix-ui/react-icons";
import { Button } from "@ui/Button";
import { Tooltip } from "@ui/Tooltip";
import groupBy from "lodash/groupBy";
import sumBy from "lodash/sumBy";
import { DailyFunctionMetrics, REST_OF_FUNCTIONS } from "hooks/usageMetrics";
import { rootComponentPath } from "api/usage";
import { useProjectById } from "api/projects";
import { deploymentTypeLabel } from "@common/lib/deploymentTypeColorClasses";
import { QuantityType } from "./lib/formatQuantity";
import {
  getSpecialRowKind,
  renderSpecialRowLabel,
} from "./specialFunctionRows";
import {
  REST_SERIES,
  UsageBySeriesChart,
  UsageSeriesRow,
} from "./UsageBySeriesChart";

// Functions past the shown count are drawn as one "All other functions"
// series, on top of the ones the query already rolled up.
const INITIAL_FUNCTION_SERIES = 10;
const FUNCTION_SERIES_SHOW_MORE_INCREMENT = 10;

const SERIES_SEPARATOR = "\u0000";

export function UsageByFunctionChart({
  rows,
  getValue,
  quantityType,
  showProject,
  selectedDate,
  setSelectedDate,
  onShowMore,
}: {
  rows: DailyFunctionMetrics[];
  getValue: (row: DailyFunctionMetrics) => number;
  quantityType?: QuantityType;
  /** Labels each function with its project, for usage across all projects. */
  showProject: boolean;
  selectedDate: number | null;
  setSelectedDate: (date: number | null) => void;
  /** Called with the number of functions listed after a Show more click, and the total. */
  onShowMore?: (shownCount: number, totalCount: number) => void;
}) {
  const [shownSeriesCount, setShownSeriesCount] = useState(
    INITIAL_FUNCTION_SERIES,
  );
  const { seriesRows, hiddenSeriesCount, rankedSeriesCount } = useMemo(() => {
    const withSeries = rows.map((row) => ({
      ds: row.ds,
      series:
        row.function === REST_OF_FUNCTIONS
          ? REST_SERIES
          : [
              row.projectId,
              row.componentPath,
              seriesFunctionPath(row.function),
              row.deploymentType ?? "",
            ].join(SERIES_SEPARATOR),
      value: getValue(row),
    }));
    const rankedSeries = Object.entries(
      groupBy(withSeries, (row) => row.series),
    )
      .filter(([series]) => series !== REST_SERIES)
      .map(([series, rowsInSeries]) => ({
        series,
        total: sumBy(rowsInSeries, (row) => row.value),
      }))
      .filter(({ total }) => total > 0)
      .sort((a, b) => b.total - a.total)
      .map(({ series }) => series);
    const topSeries = new Set(rankedSeries.slice(0, shownSeriesCount));
    return {
      seriesRows: withSeries.map(
        (row): UsageSeriesRow =>
          topSeries.has(row.series) ? row : { ...row, series: REST_SERIES },
      ),
      hiddenSeriesCount: Math.max(rankedSeries.length - shownSeriesCount, 0),
      rankedSeriesCount: rankedSeries.length,
    };
  }, [rows, getValue, shownSeriesCount]);

  return (
    <div className="flex flex-col gap-2">
      <UsageBySeriesChart
        rows={seriesRows}
        quantityType={quantityType}
        selectedDate={selectedDate}
        setSelectedDate={setSelectedDate}
        SeriesLabel={
          showProject ? FunctionWithProjectSeriesLabel : FunctionSeriesLabel
        }
        LegendLabel={
          showProject ? FunctionWithProjectLegendLabel : FunctionSeriesLabel
        }
        seriesHeader="Function"
        legendScrollToEndKey={shownSeriesCount}
      />
      {hiddenSeriesCount > 0 && (
        <Button
          className="self-center"
          variant="neutral"
          size="xs"
          icon={<ChevronDownIcon />}
          onClick={() => {
            const nextCount =
              shownSeriesCount + FUNCTION_SERIES_SHOW_MORE_INCREMENT;
            setShownSeriesCount(nextCount);
            onShowMore?.(
              Math.min(nextCount, rankedSeriesCount),
              rankedSeriesCount,
            );
          }}
        >
          Show more
        </Button>
      )}
    </div>
  );
}

// Every dashboard function (`_system/...`) is one series.
const DASHBOARD_SERIES_PATH = "_system/";

function seriesFunctionPath(path: string) {
  return getSpecialRowKind(path) === "dashboard" ? DASHBOARD_SERIES_PATH : path;
}

function parseFunctionSeries(series: string) {
  const [projectId, componentPath, path, deploymentType] =
    series.split(SERIES_SEPARATOR);
  return {
    projectId: Number(projectId),
    componentPath,
    path,
    deploymentType: functionDeploymentTypeLabel(deploymentType),
  };
}

function FunctionName({
  componentPath,
  path,
}: {
  componentPath: string;
  path: string;
}) {
  const separator = ".js:";
  const separatorPosition = path.indexOf(separator);
  const name =
    separatorPosition === -1
      ? path
      : `${path.substring(0, separatorPosition)}:${path.substring(separatorPosition + separator.length)}`;
  return (
    <span className="font-mono text-xs">
      {componentPath && componentPath !== rootComponentPath && (
        <span className="text-content-secondary">{componentPath}/</span>
      )}
      {name}
    </span>
  );
}

function FunctionSeriesLabel({
  series,
  projectName,
}: {
  series: string;
  projectName?: string;
}) {
  if (series === REST_SERIES) {
    return <>All other functions</>;
  }
  const { componentPath, path, deploymentType } = parseFunctionSeries(series);
  const specialKind = getSpecialRowKind(path);
  return (
    <span className="flex min-w-0 flex-col">
      <span className="truncate text-content-primary">
        {specialKind !== null ? (
          renderSpecialRowLabel(specialKind)
        ) : (
          <FunctionName componentPath={componentPath} path={path} />
        )}
      </span>
      <span className="truncate text-xs text-content-secondary">
        {projectName !== undefined && `${projectName} · `}
        {deploymentType}
      </span>
    </span>
  );
}

function FunctionWithProjectSeriesLabel({ series }: { series: string }) {
  const projectId =
    series === REST_SERIES ? undefined : parseFunctionSeries(series).projectId;
  const { project } = useProjectById(projectId);
  return (
    <FunctionSeriesLabel
      series={series}
      projectName={
        projectId === undefined
          ? undefined
          : (project?.name ?? `Project ${projectId}`)
      }
    />
  );
}

function FunctionWithProjectLegendLabel({ series }: { series: string }) {
  if (series !== REST_SERIES) {
    return <FunctionWithProjectSeriesLabel series={series} />;
  }
  return (
    <span className="flex items-center gap-1">
      All other functions
      <Tooltip
        tip="Select a project to narrow the list of considered functions."
        side="right"
      >
        <QuestionMarkCircledIcon />
      </Tooltip>
    </span>
  );
}

function functionDeploymentTypeLabel(deploymentType: string) {
  switch (deploymentType) {
    case "dev":
    case "prod":
    case "preview":
    case "custom":
      return deploymentTypeLabel(deploymentType);
    case "local":
      return "Local";
    default:
      return deploymentType;
  }
}
