import { niceTicks, roundFloat } from "@common/lib/charts/niceTicks";
import type { QuantityType } from "./formatQuantity";

const BYTES_PER_UNIT = 1024;

export function yAxisTicks(max: number, quantityType: QuantityType): number[] {
  const unit =
    quantityType === "storage" && max >= BYTES_PER_UNIT
      ? BYTES_PER_UNIT ** Math.floor(Math.log(max) / Math.log(BYTES_PER_UNIT))
      : 1;
  const wholeSteps = quantityType === "unit" || quantityType === "storage";
  return niceTicks(max / unit, { wholeSteps }).map((tick) =>
    roundFloat(tick * unit),
  );
}
