import { DailyMetricByTable } from "hooks/usageMetrics";
import { useMemo } from "react";
import groupBy from "lodash/groupBy";
import sumBy from "lodash/sumBy";
import { toNumericUTC } from "@common/lib/format";
import { Bar, Rectangle, ReferenceArea } from "recharts";
import { useProjectById } from "api/projects";
import { UsageNoDataError } from "./TeamUsageError";
import { QuantityType, formatQuantity } from "./lib/formatQuantity";
import { DailyChart, useChartDays } from "./DailyChart";

// When there is only a data point, we have to set the bar width manually to make it appear (https://github.com/recharts/recharts/issues/3640).
// This value has been measured manually on a desktop screen size, but it should also look good in other contexts where there is only one bar.
const SINGLE_BAR_WIDTH = 91;

const MS_IN_DAY = 24 * 60 * 60 * 1000;

// Colors for tables - we'll cycle through these
const TABLE_COLORS = [
  "fill-chart-line-1",
  "fill-chart-line-2",
  "fill-chart-line-3",
  "fill-chart-line-4",
  "fill-chart-line-5",
  "fill-chart-line-6",
  "fill-chart-line-7",
  "fill-chart-line-8",
];

// Component to render "ProjectName / tableName"
function TableDisplayName({
  projectId,
  tableName,
}: {
  projectId: number | "_rest";
  tableName: string;
}) {
  const { project, isLoading } = useProjectById(
    projectId === "_rest" ? undefined : projectId,
  );

  // Handle the _rest category (all other tables)
  if (projectId === "_rest" && tableName === "_rest") {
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

// Detail item that includes project ID and table name
interface TableDetailItem {
  projectId: number | "_rest";
  tableName: string;
  value: number;
  sortValue?: number;
  color: string;
}

// Inline detail row for a table
function TableDetailRow({
  item,
  total,
  quantityType,
}: {
  item: TableDetailItem;
  total: number;
  quantityType: QuantityType;
}) {
  const percentage = total > 0 ? (item.value / total) * 100 : 0;

  return (
    <div className="flex items-center justify-between gap-4 rounded-sm px-2 py-1 text-sm hover:bg-slate-900/5 dark:hover:bg-white/5">
      <span className="flex min-w-0 items-center gap-2">
        <span
          className="size-2.5 shrink-0 rounded-full"
          style={{
            backgroundColor: `var(--color-${item.color.replace("fill-", "")})`,
          }}
        />
        <span className="truncate">
          <TableDisplayName
            projectId={item.projectId}
            tableName={item.tableName}
          />
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-3 tabular-nums">
        <span>{formatQuantity(item.value, quantityType)}</span>
        <span className="w-12 text-right opacity-70">
          {percentage.toFixed(1)}%
        </span>
      </span>
    </div>
  );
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
  const { days, firstDataDay, lastDataDay } = useChartDays(rows);
  const { chartData, tableKeys, totalByTable } = useMemo(() => {
    // Get all unique (projectId, tableName) combinations and sort by total usage
    // Use composite key: projectId_tableName
    const byTable = groupBy(rows, (row) => `${row.projectId}_${row.tableName}`);
    const tableTotals = Object.entries(byTable).map(([key, tableRows]) => {
      const firstRow = tableRows[0];
      return {
        key,
        projectId: firstRow.projectId,
        tableName: firstRow.tableName,
        total: sumBy(tableRows, (r) => r.value),
      };
    });

    // Create quantity-sorted list for stacking (largest at bottom)
    // Also used for legend display (sorted by quantity, not alphabetically)
    // "_rest" is always shown at the top of the stack
    const stackTableKeys = [...tableTotals]
      .sort((a, b) => {
        // Always put _rest at the end (top of stack)
        if (a.projectId === "_rest" && a.tableName === "_rest") return 1;
        if (b.projectId === "_rest" && b.tableName === "_rest") return -1;
        return b.total - a.total;
      })
      .map((t) => ({
        key: t.key,
        projectId: t.projectId,
        tableName: t.tableName,
      }));

    const filledData: any[] = [];

    for (const date of days) {
      if (date < firstDataDay || date > lastDataDay) {
        filledData.push({ dateNumeric: date });
        continue;
      }
      const dayRows = rows.filter(({ ds }) => toNumericUTC(ds) === date);
      const dataPoint: any = {
        dateNumeric: date,
      };

      // For each (projectId, tableName) combination, sum up all values for that day
      for (const { key, projectId, tableName } of stackTableKeys) {
        const tableRows = dayRows.filter(
          (r) => r.projectId === projectId && r.tableName === tableName,
        );
        const total = sumBy(tableRows, (r) => r.value);
        dataPoint[`table_${key}`] = total;
      }

      filledData.push(dataPoint);
    }

    const totals = Object.fromEntries(tableTotals.map((t) => [t.key, t.total]));

    // For gauge metrics, compute totals from the most recent day
    let displayTotals = totals;
    const lastDay = filledData.find(
      ({ dateNumeric }) => dateNumeric === lastDataDay,
    );
    if (isGauge && lastDay) {
      displayTotals = Object.fromEntries(
        stackTableKeys.map(({ key }) => [
          key,
          (lastDay[`table_${key}`] as number) || 0,
        ]),
      );
    }

    return {
      chartData: filledData,
      tableKeys: stackTableKeys,
      totalByTable: displayTotals,
    };
  }, [rows, isGauge, days, firstDataDay, lastDataDay]);

  const colorMap = useMemo(() => {
    const map = new Map<string, string>();
    tableKeys.forEach(({ key }, index) => {
      const color = TABLE_COLORS[index % TABLE_COLORS.length];
      map.set(`table_${key}`, color);
    });
    return map;
  }, [tableKeys]);

  const tooltipNames = useMemo(
    () =>
      new Map(
        tableKeys.map(({ key, projectId, tableName }) => [
          `table_${key}`,
          <TableDisplayName
            key={key}
            projectId={projectId}
            tableName={tableName}
          />,
        ]),
      ),
    [tableKeys],
  );

  // Items for the inline list: show day values when a date is selected, totals otherwise
  const detailItems = useMemo((): TableDetailItem[] => {
    if (selectedDate !== null) {
      const dataPoint = chartData.find((d) => d.dateNumeric === selectedDate);
      if (dataPoint) {
        return tableKeys.map(({ key, projectId, tableName }, index) => {
          const color = TABLE_COLORS[index % TABLE_COLORS.length];
          return {
            projectId,
            tableName,
            value: (dataPoint[`table_${key}`] as number) || 0,
            sortValue: totalByTable[key] || 0,
            color,
          };
        });
      }
    }

    return tableKeys.map(({ key, projectId, tableName }, index) => {
      const color = TABLE_COLORS[index % TABLE_COLORS.length];
      return {
        projectId,
        tableName,
        value: totalByTable[key] || 0,
        color,
      };
    });
  }, [selectedDate, chartData, tableKeys, totalByTable]);

  const detailTotal = useMemo(
    () => detailItems.reduce((sum, item) => sum + item.value, 0),
    [detailItems],
  );

  if (!rows.some((row) => row.value > 0)) {
    return <UsageNoDataError />;
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="h-56">
        <DailyChart
          data={chartData}
          quantityType={quantityType}
          colorMap={colorMap}
          yAxisWidth={quantityType === "actionCompute" ? 80 : 60}
          hideTooltip={selectedDate !== null}
          tooltipNames={tooltipNames}
        >
          {tableKeys.map(({ key }, index) => {
            const color = TABLE_COLORS[index % TABLE_COLORS.length];

            return (
              <Bar
                key={key}
                dataKey={`table_${key}`}
                className={color}
                name={` `}
                barSize={chartData.length === 1 ? SINGLE_BAR_WIDTH : undefined}
                isAnimationActive={false}
                stackId="stack"
                style={{ cursor: "pointer" }}
                tabIndex={0}
                onClick={(data) => {
                  const cd = data as any;
                  if (cd?.dateNumeric) {
                    setSelectedDate(
                      cd.dateNumeric === selectedDate ? null : cd.dateNumeric,
                    );
                  }
                }}
                onKeyDown={(data, _idx, event) => {
                  if (event.key === "Enter") {
                    const cd = data as any;
                    if (cd?.dateNumeric) {
                      setSelectedDate(
                        cd.dateNumeric === selectedDate ? null : cd.dateNumeric,
                      );
                    }
                  }
                }}
                shape={(props: any) => {
                  const { dateNumeric } = props;
                  const isDimmed =
                    selectedDate !== null && selectedDate !== dateNumeric;

                  return <Rectangle {...props} opacity={isDimmed ? 0.3 : 1} />;
                }}
              />
            );
          })}
          {selectedDate !== null && (
            <ReferenceArea
              x1={selectedDate - MS_IN_DAY / 2}
              x2={selectedDate + MS_IN_DAY / 2}
              fill="currentColor"
              fillOpacity={0.06}
              ifOverflow="hidden"
            />
          )}
        </DailyChart>
      </div>

      <div className="flex flex-col gap-1">
        {detailItems
          .filter((item) => (item.sortValue ?? item.value) > 0)
          .sort((a, b) => (b.sortValue ?? b.value) - (a.sortValue ?? a.value))
          .map((item, index) => (
            <TableDetailRow
              key={index}
              item={item}
              total={detailTotal}
              quantityType={quantityType}
            />
          ))}
      </div>
    </div>
  );
}
