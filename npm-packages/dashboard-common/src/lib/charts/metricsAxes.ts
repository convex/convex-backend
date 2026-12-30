import { niceTicks } from "@common/lib/charts/niceTicks";

/**
 * Y-axis ticks for the visible series: `fixedTicks` when given, else a round
 * scale from 0 that covers the largest value.
 */
export function yTicks(
  data: object[],
  keys: string[],
  {
    fixedTicks,
    wholeSteps,
    minTop = 0,
    maxTop,
  }: {
    fixedTicks?: number[];
    wholeSteps?: boolean;
    minTop?: number;
    maxTop?: number;
  },
  /** Scales to each row's total, for series stacked on top of each other. */
  stacked = false,
) {
  if (fixedTicks) return fixedTicks;
  let max = minTop;
  for (const row of data) {
    let total = 0;
    for (const key of keys) {
      const value = (row as Record<string, unknown>)[key];
      if (typeof value !== "number") continue;
      total += value;
      if (value > max) max = value;
    }
    if (stacked && total > max) max = total;
  }
  const top = Math.min(max, maxTop ?? Infinity);
  // Of the round scales with 3 or 4 intervals, picks the one that wastes the least
  // space above the data, preferring fewer gridlines on a tie. Small whole-number
  // maxima would otherwise collapse to a single interval, such as 0–1.
  return [3, 4]
    .map((targetIntervals) =>
      niceTicks(top, { targetIntervals, wholeSteps, minIntervals: 3 }),
    )
    .reduce((best, ticks) =>
      ticks[ticks.length - 1] < best[best.length - 1] ||
      (ticks[ticks.length - 1] === best[best.length - 1] &&
        ticks.length < best.length)
        ? ticks
        : best,
    );
}

const QUARTER_HOUR_LABEL = /:(00|15|30|45) /;

/**
 * X-axis ticks at the minutes on the hour and quarter hours, such as
 * "3:15 PM", or undefined when the data has fewer than two of them.
 */
export function quarterHourTicks(data: object[]) {
  const ticks = data
    .map((row) => (row as Record<string, unknown>).time)
    .filter(
      (time): time is string =>
        typeof time === "string" && QUARTER_HOUR_LABEL.test(time),
    );
  return ticks.length >= 2 ? ticks : undefined;
}
