const STEP_MANTISSAS = [1, 2, 2.5, 5, 10];

/**
 * Evenly spaced y-axis ticks from 0 to the first round value at or above
 * `max`, with steps of 1, 2, 2.5 or 5 times a power of ten and at least
 * `minIntervals` intervals.
 */
export function niceTicks(
  max: number,
  {
    targetIntervals = 4,
    wholeSteps = false,
    minIntervals = 1,
  }: {
    targetIntervals?: number;
    wholeSteps?: boolean;
    minIntervals?: number;
  } = {},
): number[] {
  const step = max > 0 ? niceStep(max / targetIntervals, wholeSteps) : 1;
  const intervals = Math.max(minIntervals, Math.ceil(max / step - 1e-9));
  return Array.from({ length: intervals + 1 }, (_, i) => roundFloat(i * step));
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

export function roundFloat(value: number): number {
  return Number(value.toPrecision(12));
}
