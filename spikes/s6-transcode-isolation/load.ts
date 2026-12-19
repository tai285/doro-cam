/** Spike S6: a small closed-loop HTTP load generator and the latency analysis (no extra dependency). */
import { percentile } from '../lib/stats.ts';

export interface LoadResult {
  /** Latency of every successful request, in ms. */
  latenciesMs: number[];
  errors: number;
  /** Failed requests by cause, such as `status 503` or `TimeoutError`, so a failing run can be explained. */
  errorKinds: Record<string, number>;
  durationMs: number;
}

export interface LoadOptions {
  url: string;
  concurrency: number;
  durationMs: number;
  /** Per-request timeout in ms. */
  timeoutMs?: number;
  /** Clock and fetch are injectable for tests. */
  now?: () => number;
  fetchImpl?: typeof fetch;
}

/** Runs `concurrency` workers that each send the next request as soon as the previous one finishes. */
export async function runLoad(options: LoadOptions): Promise<LoadResult> {
  const now = options.now ?? (() => performance.now());
  const doFetch = options.fetchImpl ?? fetch;
  const latenciesMs: number[] = [];
  let errors = 0;
  const errorKinds: Record<string, number> = {};
  const fail = (kind: string) => {
    errors++;
    errorKinds[kind] = (errorKinds[kind] ?? 0) + 1;
  };
  const start = now();
  const deadline = start + options.durationMs;
  const worker = async () => {
    while (now() < deadline) {
      const t0 = now();
      try {
        const response = await doFetch(options.url, { signal: AbortSignal.timeout(options.timeoutMs ?? 5000) });
        await response.arrayBuffer();
        if (response.ok) latenciesMs.push(now() - t0);
        else fail(`status ${response.status}`);
      } catch (error) {
        const cause = error instanceof Error && error.cause instanceof Error ? `: ${error.cause.message}` : '';
        fail(error instanceof Error ? `${error.name}${cause}` : 'unknown');
      }
    }
  };
  await Promise.all(Array.from({ length: options.concurrency }, worker));
  return { latenciesMs, errors, errorKinds, durationMs: now() - start };
}

export interface LatencyStats {
  requests: number;
  errors: number;
  rps: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
}

export function latencyStats(result: LoadResult): LatencyStats {
  if (result.latenciesMs.length === 0) throw new RangeError('no successful requests');
  return {
    requests: result.latenciesMs.length,
    errors: result.errors,
    rps: (result.latenciesMs.length / result.durationMs) * 1000,
    p50Ms: percentile(result.latenciesMs, 0.5),
    p95Ms: percentile(result.latenciesMs, 0.95),
    p99Ms: percentile(result.latenciesMs, 0.99),
  };
}

/** S6 success criterion: API p95 under a concurrent transcode degrades by less than 20%. */
export const MAX_P95_DEGRADATION_PCT = 20;

export interface Degradation {
  baselineP95Ms: number;
  p95Ms: number;
  degradationPct: number;
  errorRatePct: number;
  passes: boolean;
}

export function degradation(baseline: LatencyStats, loaded: LatencyStats, maxPct = MAX_P95_DEGRADATION_PCT): Degradation {
  const degradationPct = ((loaded.p95Ms - baseline.p95Ms) / baseline.p95Ms) * 100;
  const errorRatePct = (loaded.errors / (loaded.requests + loaded.errors)) * 100;
  return { baselineP95Ms: baseline.p95Ms, p95Ms: loaded.p95Ms, degradationPct, errorRatePct, passes: degradationPct < maxPct && loaded.errors === 0 };
}

/** Parses the memory column of `docker stats` ("123.4MiB / 2GiB") into MiB of usage. */
export function parseDockerMemMiB(text: string): number | null {
  const m = /^\s*([\d.]+)\s*([KMG]i?B|B)\b/.exec(text);
  if (!m) return null;
  const value = Number(m[1]);
  const unit = m[2]!;
  const factor: Record<string, number> = { B: 1 / 1048576, KiB: 1 / 1024, KB: 1 / 1024, MiB: 1, MB: 1, GiB: 1024, GB: 1024 };
  return value * (factor[unit] ?? Number.NaN);
}

/** Parses VmRSS (kB) out of /proc/<pid>/status text, in MiB. */
export function parseVmRssMiB(status: string): number | null {
  const m = /^VmRSS:\s+(\d+)\s+kB/m.exec(status);
  return m ? Number(m[1]) / 1024 : null;
}
