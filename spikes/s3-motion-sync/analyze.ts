/**
 * Spike S3 analyzer: measures A/V sync and still-to-clip alignment of a Motion Memory captured from the
 * synthetic camera (docs/research/spikes.md S3). The synthetic source (SyntheticBackend.kt) draws, from a
 * shared clock t0:
 *   - a white full-frame flash for the first 100 ms of every second (video only, never in stills);
 *   - a 1 kHz beep for the first 100 ms of every second (audio);
 *   - an orange bar whose left edge is at x = (t - t0) / 4 ms modulo the frame width (video and stills).
 * Pure functions here; media decoding lives in media.ts.
 */
import { mean, percentile } from '../lib/stats.ts';

/** Frame timestamps and the facts read from one horizontal strip of each frame. */
export interface FrameSample {
  /** Presentation time in ms from the first video frame. */
  ptsMs: number;
  /** Median luma (0..255) across the strip. */
  luma: number;
  /** Left edge of the orange bar in pixels, or null when no bar was found. */
  barPx: number | null;
}

/** BT.601 luma of an 8-bit RGB triple. */
export function luma(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/** True for the synthetic bar colour rgb(230, 160, 40), with room for codec and JPEG error. */
export function isBarColour(r: number, g: number, b: number): boolean {
  return r > 170 && g > 100 && g < 215 && b < 110 && r - b > 100;
}

/** Median luma of an RGB24 row. */
export function rowMedianLuma(row: Uint8Array): number {
  const values: number[] = [];
  for (let i = 0; i + 2 < row.length; i += 3) values.push(luma(row[i]!, row[i + 1]!, row[i + 2]!));
  if (values.length === 0) throw new RangeError('empty row');
  values.sort((a, b) => a - b);
  return values[Math.floor(values.length / 2)]!;
}

/**
 * Left edge (pixel index) of the orange bar in an RGB24 row: the first bar-coloured pixel whose left
 * neighbour is not bar-coloured, needing a run of at least `minRun` pixels so codec noise is ignored.
 */
export function barLeftEdge(row: Uint8Array, minRun = 3): number | null {
  const width = Math.floor(row.length / 3);
  const bar = (x: number) => isBarColour(row[x * 3]!, row[x * 3 + 1]!, row[x * 3 + 2]!);
  for (let x = 0; x < width; x++) {
    if (!bar(x) || (x > 0 && bar(x - 1))) continue;
    let run = 0;
    while (x + run < width && bar(x + run)) run++;
    if (run >= minRun || x + run === width) return x;
  }
  return null;
}

/**
 * Times (ms) where the picture switches from normal to the white flash. A flash already on in the first
 * frame started before the clip and cannot be timed, so it is not an onset.
 */
export function flashOnsetsMs(frames: readonly FrameSample[], threshold = 200): number[] {
  const onsets: number[] = [];
  let previousBright = true;
  for (const f of frames) {
    const bright = f.luma > threshold;
    if (bright && !previousBright) onsets.push(f.ptsMs);
    previousBright = bright;
  }
  return onsets;
}

/**
 * Times (ms) where mono 16-bit PCM goes from silence to the beep, using RMS over `windowMs` windows.
 * `startMs` is the presentation time of the first sample. A beep already sounding at the start is skipped.
 */
export function toneOnsetsMs(pcm: Int16Array, sampleRate: number, startMs = 0, windowMs = 1, rmsThreshold = 2500): number[] {
  const window = Math.max(1, Math.round((sampleRate * windowMs) / 1000));
  const onsets: number[] = [];
  let previousLoud = true;
  for (let i = 0; i + window <= pcm.length; i += window) {
    let sumSq = 0;
    for (let k = 0; k < window; k++) {
      const v = pcm[i + k]!;
      sumSq += v * v;
    }
    const loud = Math.sqrt(sumSq / window) > rmsThreshold;
    if (loud && !previousLoud) onsets.push(startMs + (i * 1000) / sampleRate);
    previousLoud = loud;
  }
  return onsets;
}

/**
 * Pairs each flash with the nearest beep and returns beep - flash in ms (positive: sound late). Flashes
 * with no beep within `maxPairMs` are dropped (for example a beep cut off at the clip's end).
 */
export function pairOffsetsMs(flashes: readonly number[], beeps: readonly number[], maxPairMs = 300): number[] {
  const offsets: number[] = [];
  for (const flash of flashes) {
    let best: number | null = null;
    for (const beep of beeps) if (best === null || Math.abs(beep - flash) < Math.abs(best - flash)) best = beep;
    if (best !== null && Math.abs(best - flash) <= maxPairMs) offsets.push(best - flash);
  }
  return offsets;
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

/** Synthetic clock time (ms, modulo the bar's period) encoded by a bar edge in a frame `width` pixels wide. */
export const BAR_MS_PER_PX = 4;

/**
 * Signed difference (ms) between the clock times encoded by two bar positions, taken modulo the common
 * period of both frame widths (the bar wraps every width x 4 ms). Positive: the clip frame is later.
 */
export function barTimeDifferenceMs(stillPx: number, stillWidth: number, clipPx: number, clipWidth: number): number {
  const period = gcd(stillWidth * BAR_MS_PER_PX, clipWidth * BAR_MS_PER_PX);
  let d = (clipPx * BAR_MS_PER_PX - stillPx * BAR_MS_PER_PX) % period;
  if (d < 0) d += period;
  if (d > period / 2) d -= period;
  return d === 0 ? 0 : d;
}

/** The frame displayed at time `tMs`: the last frame whose pts is at or before it (or the first frame). */
export function frameAt(frames: readonly FrameSample[], tMs: number): FrameSample {
  if (frames.length === 0) throw new RangeError('no frames');
  let chosen = frames[0]!;
  for (const f of frames) if (f.ptsMs <= tMs + 1e-6) chosen = f;
  return chosen;
}

/** Median frame interval in ms. */
export function frameIntervalMs(frames: readonly FrameSample[]): number {
  const gaps: number[] = [];
  for (let i = 1; i < frames.length; i++) gaps.push(frames[i]!.ptsMs - frames[i - 1]!.ptsMs);
  if (gaps.length === 0) throw new RangeError('need two frames');
  gaps.sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)]!;
}

/** Everything measured for one capture. */
export interface CaptureMeasurement {
  name: string;
  durationMs: number;
  flashes: number[];
  beeps: number[];
  /** beep - flash per paired flash. */
  offsetsMs: number[];
  /** Worst |offset| in this capture, or null when nothing could be paired. */
  worstOffsetMs: number | null;
  /** Clip frame at keyFrameTimeMs vs the still, in ms (null when a bar was not found). */
  keyFrameErrorMs: number | null;
  frameIntervalMs: number;
}

export interface S3Criteria {
  maxOffsetMs: number;
  /** Required passing runs, e.g. 19 of 20. */
  requiredPasses: number;
}

export const S3_CRITERIA: S3Criteria = { maxOffsetMs: 45, requiredPasses: 19 };

export interface S3Summary {
  runs: number;
  passing: number;
  passed: boolean;
  offsetMeanMs: number | null;
  offsetP95AbsMs: number | null;
  offsetMaxAbsMs: number | null;
  keyFrameMaxAbsMs: number | null;
  failures: string[];
}

/** A run passes when every paired offset is within the limit and the key frame is within one frame. */
export function runPasses(m: CaptureMeasurement, criteria: S3Criteria = S3_CRITERIA): { ok: boolean; reason?: string } {
  if (m.offsetsMs.length === 0) return { ok: false, reason: `${m.name}: no flash/beep pair found` };
  if (m.worstOffsetMs !== null && Math.abs(m.worstOffsetMs) > criteria.maxOffsetMs) {
    return { ok: false, reason: `${m.name}: A/V offset ${m.worstOffsetMs.toFixed(1)} ms > ${criteria.maxOffsetMs} ms` };
  }
  if (m.keyFrameErrorMs === null) return { ok: false, reason: `${m.name}: key frame could not be located` };
  if (Math.abs(m.keyFrameErrorMs) > m.frameIntervalMs + 0.5) {
    return { ok: false, reason: `${m.name}: key frame off by ${m.keyFrameErrorMs.toFixed(1)} ms (> 1 frame of ${m.frameIntervalMs.toFixed(1)} ms)` };
  }
  return { ok: true };
}

export function summarize(measurements: readonly CaptureMeasurement[], criteria: S3Criteria = S3_CRITERIA): S3Summary {
  const failures: string[] = [];
  let passing = 0;
  for (const m of measurements) {
    const verdict = runPasses(m, criteria);
    if (verdict.ok) passing++;
    else failures.push(verdict.reason!);
  }
  const offsets = measurements.flatMap((m) => m.offsetsMs);
  const abs = offsets.map(Math.abs);
  const keyErrors = measurements.flatMap((m) => (m.keyFrameErrorMs === null ? [] : [Math.abs(m.keyFrameErrorMs)]));
  return {
    runs: measurements.length,
    passing,
    passed: passing >= criteria.requiredPasses,
    offsetMeanMs: offsets.length ? mean(offsets) : null,
    offsetP95AbsMs: abs.length ? percentile(abs, 0.95) : null,
    offsetMaxAbsMs: abs.length ? Math.max(...abs) : null,
    keyFrameMaxAbsMs: keyErrors.length ? Math.max(...keyErrors) : null,
    failures,
  };
}
