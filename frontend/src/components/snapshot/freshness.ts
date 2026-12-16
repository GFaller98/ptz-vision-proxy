/** A picture is stale when it is older than 3 poll intervals, and at least 30 s old. */
export function isStale(ageMs: number, intervalMs: number | false): boolean {
  const limit = Math.max(3 * (intervalMs === false ? 10_000 : intervalMs), 30_000);
  return ageMs > limit;
}
