/** Small statistics helpers shared by the spike analyzers. */

export function mean(values: readonly number[]): number {
  if (values.length === 0) throw new RangeError('mean of an empty list');
  return values.reduce((s, v) => s + v, 0) / values.length;
}

/**
 * Percentile with the nearest-rank method (the same rule as the profile parity code in
 * apps/mobile/lib/profiles/renderer.dart): the value at index ceil((n - 1) * p) of the sorted list.
 */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) throw new RangeError('percentile of an empty list');
  if (!(p >= 0 && p <= 1)) throw new RangeError(`percentile must be in [0, 1], got ${p}`);
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil((sorted.length - 1) * p)] as number;
}

export function max(values: readonly number[]): number {
  if (values.length === 0) throw new RangeError('max of an empty list');
  return values.reduce((m, v) => (v > m ? v : m), -Infinity);
}
