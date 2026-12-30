/** Upper bounds, in percent, of the cache hit rate heatmap's color buckets. */
export const CACHE_HIT_RATE_BUCKETS = [
  10, 20, 30, 40, 50, 60, 70, 80, 90, 100,
] as const;

/**
 * Upper bounds, in percent, of the failure rate heatmap's color buckets. Most
 * functions fail rarely, so the buckets are finest near 0%, and a bucket holds
 * exactly 0% so any failure changes a cell's color.
 */
export const FAILURE_RATE_BUCKETS = [
  0, 0.5, 1, 2, 5, 10, 20, 40, 70, 100,
] as const;

/**
 * The index of the first bucket whose inclusive upper bound is at least
 * `value`, or the last bucket for values above every bound.
 */
export function bucketOf(upperBounds: readonly number[], value: number) {
  const bucket = upperBounds.findIndex((bound) => value <= bound);
  return bucket === -1 ? upperBounds.length - 1 : bucket;
}
