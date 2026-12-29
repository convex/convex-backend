// Items have 4px of horizontal padding for their focus ring, so the visual gap
// between labels is 12px.
export const LEGEND_GAP = 4;
// The last item that fits is truncated rather than moved into the overflow
// menu when at least this much of it can be shown.
const MIN_TRUNCATED_WIDTH = 100;

/**
 * How many legend items, of the given widths, fit on one line of `available`
 * px, leaving room for a "+N" button of `moreWidth` px (its gap included)
 * when some don't fit.
 */
export function countThatFit(
  widths: number[],
  available: number,
  moreWidth: number,
) {
  const total = widths.reduce(
    (sum, width, i) => sum + (i > 0 ? LEGEND_GAP : 0) + width,
    0,
  );
  if (total <= available) return widths.length;
  let used = 0;
  for (let i = 0; i < widths.length; i++) {
    const isLast = i === widths.length - 1;
    const reserve = isLast ? 0 : moreWidth;
    const next = used + (i > 0 ? LEGEND_GAP : 0) + widths[i];
    if (next + reserve > available) {
      const remaining = available - reserve - used - (i > 0 ? LEGEND_GAP : 0);
      return remaining >= MIN_TRUNCATED_WIDTH || i === 0 ? i + 1 : i;
    }
    used = next;
  }
  return widths.length;
}
