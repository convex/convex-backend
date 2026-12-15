import {
  RefObject,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { DownloadIcon } from "@radix-ui/react-icons";
import { Button } from "@ui/Button";
import { usePostHog } from "hooks/usePostHog";
import { QuantityType } from "./lib/formatQuantity";

const UNIT_BY_QUANTITY_TYPE: Record<QuantityType, string | null> = {
  unit: null,
  storage: "bytes",
  actionCompute: "GB-hours",
  textSearch: "query-GB",
  currency: "USD",
  spend: "USD",
};

// Rounds like `formatSpend`, without the currency symbol or grouping.
const SPEND_CSV_FORMAT = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  useGrouping: false,
});

export type UsageCsvSeries = { key: string; pivotValues: string[] };

export function usageCsv(
  data: Record<string, number>[],
  pivotHeaders: string[],
  series: UsageCsvSeries[],
  quantityType: QuantityType,
) {
  const unit = UNIT_BY_QUANTITY_TYPE[quantityType];
  const header = ["Date", ...pivotHeaders, unit ? `Value (${unit})` : "Value"];
  const lines = data.flatMap((day) => {
    const hasData = Object.keys(day).some((key) => key !== "dateNumeric");
    return series.map(({ key, pivotValues }) => {
      if (pivotValues.length !== pivotHeaders.length) {
        throw new Error(
          `Expected ${pivotHeaders.length} pivot values for ${key}, got ${pivotValues.length}`,
        );
      }
      return [
        new Date(day.dateNumeric).toISOString().slice(0, 10),
        ...pivotValues,
        !hasData
          ? ""
          : quantityType === "spend"
            ? SPEND_CSV_FORMAT.format(day[key] ?? 0)
            : String(day[key] ?? 0),
      ];
    });
  });
  return [header, ...lines]
    .map((line) => line.map(csvField).join(","))
    .join("\r\n");
}

function csvField(field: string) {
  const value = /^[=+\-@\t\r]/.test(field) ? `'${field}` : field;
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

export type UsageCsvExport = {
  chartName: string;
  getCsv: () => string;
  firstDay: number;
  lastDay: number;
};

type RegisterUsageCsvExport = (
  exporter: RefObject<UsageCsvExport | null>,
) => () => void;

export const UsageCsvExportContext =
  createContext<RegisterUsageCsvExport | null>(null);

export function useUsageCsvExport(exporter: UsageCsvExport | null) {
  const register = useContext(UsageCsvExportContext);
  const latest = useRef(exporter);
  useEffect(() => {
    latest.current = exporter;
  });
  const enabled = exporter !== null;
  useEffect(
    () => (enabled && register ? register(latest) : undefined),
    [register, enabled],
  );
}

export function useUsageCsvExportButton(exportName: string | undefined) {
  const { capture } = usePostHog();
  const [exporter, setExporter] =
    useState<RefObject<UsageCsvExport | null> | null>(null);
  const register = useCallback<RegisterUsageCsvExport>((ref) => {
    setExporter(() => ref);
    return () => setExporter((current) => (current === ref ? null : current));
  }, []);
  const button = exportName !== undefined && (
    <Button
      variant="neutral"
      size="sm"
      icon={<DownloadIcon />}
      disabled={exporter === null}
      onClick={() => {
        const current = exporter?.current ?? null;
        if (current === null) {
          return;
        }
        capture("usage_csv_exported", {
          exportName,
          chartName: current.chartName,
        });
        const fileName = [
          exportName,
          current.chartName,
          new Date(current.firstDay).toISOString().slice(0, 10),
          "to",
          new Date(current.lastDay).toISOString().slice(0, 10),
        ]
          .join("-")
          .toLowerCase()
          .replaceAll(/[^a-z0-9-]+/g, "-");
        const url = URL.createObjectURL(
          new Blob([current.getCsv()], { type: "text/csv;charset=utf-8" }),
        );
        const link = document.createElement("a");
        link.href = url;
        link.download = `${fileName}.csv`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }}
    >
      Export CSV
    </Button>
  );
  return { register, button };
}
