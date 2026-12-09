import type { QuantityType } from "./formatQuantity";

const TARGET_INTERVALS = 4;
const STEP_MANTISSAS = [1, 2, 2.5, 5, 10];
const BYTES_PER_UNIT = 1024;

export function yAxisTicks(max: number, quantityType: QuantityType): number[] {
  const unit =
    quantityType === "storage" && max >= BYTES_PER_UNIT
      ? BYTES_PER_UNIT ** Math.floor(Math.log(max) / Math.log(BYTES_PER_UNIT))
      : 1;
  const wholeSteps = quantityType === "unit" || quantityType === "storage";
  const scaledMax = max / unit;
  const step =
    scaledMax > 0 ? niceStep(scaledMax / TARGET_INTERVALS, wholeSteps) : 1;
  const intervals = Math.max(1, Math.ceil(scaledMax / step - 1e-9));
  return Array.from({ length: intervals + 1 }, (_, i) =>
    roundFloat(i * step * unit),
  );
}

function niceStep(roughStep: number, wholeSteps: boolean): number {
  const minStep = wholeSteps ? Math.max(roughStep, 1) : roughStep;
  const magnitude = 10 ** Math.floor(Math.log10(minStep));
  const step = STEP_MANTISSAS.map((m) => roundFloat(m * magnitude)).find(
    (candidate) =>
      candidate >= minStep * (1 - 1e-9) &&
      (!wholeSteps || Number.isInteger(candidate)),
  );
  if (step === undefined) {
    throw new Error(`No y-axis step found for ${roughStep}`);
  }
  return step;
}

function roundFloat(value: number): number {
  return Number(value.toPrecision(12));
}
