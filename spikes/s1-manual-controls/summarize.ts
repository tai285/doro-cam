/**
 * Spike S1: turns the characteristics dump and the requested-vs-applied sweep written by
 * SpikeMeasurementsInstrumentedTest (packages/doro_camera androidTest) into the facts recorded in
 * docs/specs/capability-matrix.md and docs/research/spikes.md.
 */

export const HARDWARE_LEVELS: Record<number, string> = { 0: 'LIMITED', 1: 'FULL', 2: 'LEGACY', 3: 'LEVEL_3', 4: 'EXTERNAL' };

export const CAPABILITIES: readonly string[] = [
  'BACKWARD_COMPATIBLE', 'MANUAL_SENSOR', 'MANUAL_POST_PROCESSING', 'RAW', 'PRIVATE_REPROCESSING',
  'READ_SENSOR_SETTINGS', 'BURST_CAPTURE', 'YUV_REPROCESSING', 'DEPTH_OUTPUT', 'CONSTRAINED_HIGH_SPEED_VIDEO',
  'MOTION_TRACKING', 'LOGICAL_MULTI_CAMERA', 'MONOCHROME', 'SECURE_IMAGE_DATA', 'SYSTEM_CAMERA',
  'OFFLINE_PROCESSING', 'ULTRA_HIGH_RESOLUTION_SENSOR', 'REMOSAIC_REPROCESSING', 'DYNAMIC_RANGE_TEN_BIT',
  'STREAM_USE_CASE', 'COLOR_SPACE_PROFILES',
];

const FACING: Record<number, string> = { 0: 'front', 1: 'back', 2: 'external' };
const AWB_MODES: Record<number, string> = { 0: 'off', 1: 'auto', 2: 'incandescent', 3: 'fluorescent', 4: 'warm-fluorescent', 5: 'daylight', 6: 'cloudy', 7: 'twilight', 8: 'shade' };

type Json = unknown;
interface DumpCamera {
  id: string;
  physicalOf: string | null;
  keys: Record<string, Json>;
}
export interface CharacteristicsDump {
  device: Record<string, Json>;
  cameras: DumpCamera[];
}

export interface CameraSummary {
  id: string;
  physicalOf: string | null;
  facing: string;
  hardwareLevel: string;
  capabilities: string[];
  manualSensor: boolean;
  iso: [number, number] | null;
  exposureTimeNs: [number, number] | null;
  exposureCompensation: { range: [number, number]; step: number } | null;
  minFocusDiopters: number | null;
  focalLengthsMm: number[];
  apertures: number[];
  zoomRatio: [number, number] | null;
  awbModes: string[];
  physicalIds: string[];
}

function pair(v: Json): [number, number] | null {
  return Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && typeof v[1] === 'number' ? [v[0], v[1]] : null;
}
function numbers(v: Json): number[] {
  return Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number') : [];
}
function num(v: Json): number | null {
  return typeof v === 'number' ? v : null;
}

export function summarizeCamera(camera: DumpCamera, all: readonly DumpCamera[] = []): CameraSummary {
  const k = camera.keys;
  const caps = numbers(k['android.request.availableCapabilities']).map((c) => CAPABILITIES[c] ?? `UNKNOWN_${c}`);
  const range = pair(k['android.control.aeCompensationRange']);
  const step = num(k['android.control.aeCompensationStep']);
  const level = num(k['android.info.supportedHardwareLevel']);
  const minFocus = num(k['android.lens.info.minimumFocusDistance']);
  return {
    id: camera.id,
    physicalOf: camera.physicalOf,
    facing: FACING[num(k['android.lens.facing']) ?? -1] ?? 'unknown',
    hardwareLevel: level === null ? 'UNKNOWN' : (HARDWARE_LEVELS[level] ?? `UNKNOWN_${level}`),
    capabilities: caps,
    manualSensor: caps.includes('MANUAL_SENSOR'),
    iso: pair(k['android.sensor.info.sensitivityRange']),
    exposureTimeNs: pair(k['android.sensor.info.exposureTimeRange']),
    exposureCompensation: range && step !== null && !(range[0] === 0 && range[1] === 0) ? { range, step } : null,
    minFocusDiopters: minFocus !== null && minFocus > 0 ? minFocus : null,
    focalLengthsMm: numbers(k['android.lens.info.availableFocalLengths']),
    apertures: numbers(k['android.lens.info.availableApertures']),
    zoomRatio: pair(k['android.control.zoomRatioRange']),
    awbModes: numbers(k['android.control.awbAvailableModes']).map((m) => AWB_MODES[m] ?? `mode${m}`),
    physicalIds: all.filter((c) => c.physicalOf === camera.id).map((c) => c.id),
  };
}

export function summarizeCharacteristics(dump: CharacteristicsDump): CameraSummary[] {
  if (!Array.isArray(dump.cameras)) throw new TypeError('characteristics dump has no cameras array');
  return dump.cameras.map((c) => summarizeCamera(c, dump.cameras));
}

export interface SweepRow {
  camera: string;
  facing: string;
  control: string;
  requested: number;
  appliedPreview: number | null;
  appliedCapture: number | null;
  mismatches: string[];
}

export interface SweepVerdict extends SweepRow {
  /** |applied - requested| / requested in percent (absolute difference when requested is 0), or null. */
  errorPct: number | null;
  tracks: boolean;
}

/** Tolerances: what counts as "applied tracks requested" per control (the device may snap to its steps). */
export const TOLERANCE: Record<string, { relative: number; absolute: number }> = {
  iso: { relative: 0.05, absolute: 1 },
  exposureTimeNs: { relative: 0.1, absolute: 1000 },
  exposureBiasEv: { relative: 0, absolute: 0.2 },
  focusDistanceDiopters: { relative: 0.1, absolute: 0.05 },
  zoomRatio: { relative: 0.05, absolute: 0.01 },
  // estimated Kelvin from gains is an approximation; 10% means the gains moved the right way and amount
  kelvin: { relative: 0.1, absolute: 50 },
};

export function judgeRow(row: SweepRow): SweepVerdict {
  const applied = row.appliedCapture;
  if (applied === null) return { ...row, errorPct: null, tracks: false };
  const diff = Math.abs(applied - row.requested);
  const tol = TOLERANCE[row.control] ?? { relative: 0.05, absolute: 0 };
  const errorPct = row.requested !== 0 ? (diff / Math.abs(row.requested)) * 100 : diff;
  return { ...row, errorPct, tracks: diff <= Math.abs(row.requested) * tol.relative + tol.absolute };
}

export interface ControlSummary {
  camera: string;
  control: string;
  values: number;
  tracking: number;
  worstErrorPct: number | null;
}

export function summarizeSweep(rows: readonly SweepRow[]): { verdicts: SweepVerdict[]; controls: ControlSummary[] } {
  const verdicts = rows.map(judgeRow);
  const groups = new Map<string, SweepVerdict[]>();
  for (const v of verdicts) {
    const key = `${v.camera}\u0000${v.control}`;
    groups.set(key, [...(groups.get(key) ?? []), v]);
  }
  const controls = [...groups.values()].map((g) => {
    const errors = g.flatMap((v) => (v.errorPct === null ? [] : [v.errorPct]));
    return {
      camera: g[0]!.camera,
      control: g[0]!.control,
      values: g.length,
      tracking: g.filter((v) => v.tracks).length,
      worstErrorPct: errors.length ? Math.max(...errors) : null,
    };
  });
  return { verdicts, controls };
}

const fmtPair = (p: [number, number] | null, unit = '') => (p ? `${p[0]}–${p[1]}${unit}` : '—');

export function camerasMarkdown(cameras: readonly CameraSummary[]): string {
  const lines = ['| Camera | Facing | Level | MANUAL_SENSOR | ISO | Exposure (ns) | EV | Min focus (D) | Focal (mm) | Zoom | AWB modes | Physical IDs |', '|---|---|---|---|---|---|---|---|---|---|---|---|'];
  for (const c of cameras) {
    const ev = c.exposureCompensation ? `${+(c.exposureCompensation.range[0] * c.exposureCompensation.step).toFixed(2)}…${+(c.exposureCompensation.range[1] * c.exposureCompensation.step).toFixed(2)} (step ${c.exposureCompensation.step.toFixed(3)})` : '—';
    lines.push(
      `| ${c.id}${c.physicalOf ? ` (physical of ${c.physicalOf})` : ''} | ${c.facing} | ${c.hardwareLevel} | ${c.manualSensor ? 'yes' : 'no'} | ${fmtPair(c.iso)} | ${fmtPair(c.exposureTimeNs)} | ${ev} | ${c.minFocusDiopters ?? '—'} | ${c.focalLengthsMm.join(', ') || '—'} | ${fmtPair(c.zoomRatio, '×')} | ${c.awbModes.join(', ') || '—'} | ${c.physicalIds.join(', ') || '—'} |`,
    );
  }
  return lines.join('\n');
}

export function sweepMarkdown(verdicts: readonly SweepVerdict[]): string {
  const lines = ['| Camera | Control | Requested | Applied (preview) | Applied (capture) | Error | Tracks | Mismatches |', '|---|---|---|---|---|---|---|---|'];
  const r = (v: number | null) => (v === null ? '—' : Number.isInteger(v) ? String(v) : v.toFixed(3));
  for (const v of verdicts) {
    lines.push(`| ${v.camera} | ${v.control} | ${r(v.requested)} | ${r(v.appliedPreview)} | ${r(v.appliedCapture)} | ${v.errorPct === null ? '—' : `${v.errorPct.toFixed(1)}%`} | ${v.tracks ? 'yes' : 'no'} | ${v.mismatches.join(', ') || '—'} |`);
  }
  return lines.join('\n');
}
