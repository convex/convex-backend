import { JSX, useEffect, useState } from "react";

import { ChartDataSource, ChartData } from "@common/lib/charts/types";
import { HealthCard } from "@common/elements/HealthCard";
import {
  MetricsChartSkeleton,
  MetricsLineChart,
} from "@common/elements/MetricsLineChart";
import {
  type MetricFormat,
  metricFormats,
} from "@common/lib/charts/metricFormats";

type Title = "Cache Hit Rate" | "Function Calls" | "Errors" | "Execution Time";

const FORMAT_BY_TITLE: Record<Title, MetricFormat> = {
  "Cache Hit Rate": metricFormats.fullPercent,
  "Function Calls": metricFormats.count,
  Errors: metricFormats.count,
  "Execution Time": metricFormats.milliseconds,
};

export function SingleGraph({
  title,
  dataSource,
  data,
  syncId,
}: {
  title: Title;
  syncId?: string;
} & (
  | { dataSource: ChartDataSource; data?: undefined }
  | { dataSource?: undefined; data: ChartData }
)): JSX.Element {
  const [chartData, setChartData] = useState<ChartData | undefined>(data);

  useEffect(() => {
    async function getChartData() {
      if (!dataSource) return;
      const initEndDate = new Date();
      const initStartDate = new Date(initEndDate);
      initStartDate.setHours(initStartDate.getHours() - 1);
      setChartData(await dataSource(initStartDate, initEndDate));
    }
    void getChartData();
  }, [dataSource]);

  return (
    <HealthCard title={title}>
      {chartData ? (
        <MetricsLineChart
          data={chartData.data}
          series={chartData.lineKeys.map(({ key, name, color }) => ({
            key,
            color,
            label: name,
          }))}
          metricFormat={FORMAT_BY_TITLE[title]}
          syncId={syncId}
        />
      ) : (
        <MetricsChartSkeleton />
      )}
    </HealthCard>
  );
}
