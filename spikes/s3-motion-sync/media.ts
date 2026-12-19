/** Decodes Motion Memory clips and stills with ffmpeg into the inputs of analyze.ts. */
import { ffmpeg, ffprobeJson } from '../lib/ffmpeg.ts';
import {
  barLeftEdge,
  barTimeDifferenceMs,
  flashOnsetsMs,
  frameAt,
  frameIntervalMs,
  pairOffsetsMs,
  rowMedianLuma,
  toneOnsetsMs,
  type CaptureMeasurement,
  type FrameSample,
} from './analyze.ts';

interface ProbeStream {
  codec_type: string;
  width?: number;
  height?: number;
  start_time?: string;
}
interface ProbeFrame {
  best_effort_timestamp_time?: string;
  pts_time?: string;
}

function streams(path: string): ProbeStream[] {
  const json = ffprobeJson(['-show_streams', path]) as { streams: ProbeStream[] };
  return json.streams;
}

/** Row used for every measurement: 5% from the top, clear of the caption drawn at half height. */
export function stripRow(height: number): number {
  return Math.max(0, Math.floor(height * 0.025)) * 2; // even, for 4:2:0 chroma
}

/** Reads one RGB24 row per video frame plus its timestamp (ms from the first frame). */
export function readFrames(path: string): { frames: FrameSample[]; width: number; height: number; videoStartMs: number } {
  const video = streams(path).find((s) => s.codec_type === 'video');
  if (!video?.width || !video.height) throw new Error(`${path}: no video stream`);
  const { width, height } = video;
  const probe = ffprobeJson(['-select_streams', 'v:0', '-show_entries', 'frame=best_effort_timestamp_time,pts_time', '-show_frames', path]) as { frames: ProbeFrame[] };
  const times = probe.frames.map((f) => Number(f.best_effort_timestamp_time ?? f.pts_time));
  const raw = ffmpeg(['-i', path, '-map', '0:v:0', '-fps_mode', 'passthrough', '-vf', `crop=${width}:2:0:${stripRow(height)}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  const rowBytes = width * 3;
  const frameBytes = rowBytes * 2; // two rows per frame; only the first is used
  const count = Math.min(times.length, Math.floor(raw.length / frameBytes));
  const first = times[0] ?? 0;
  const frames: FrameSample[] = [];
  for (let i = 0; i < count; i++) {
    const row = new Uint8Array(raw.buffer, raw.byteOffset + i * frameBytes, rowBytes);
    frames.push({ ptsMs: ((times[i] as number) - first) * 1000, luma: rowMedianLuma(row), barPx: barLeftEdge(row) });
  }
  return { frames, width, height, videoStartMs: first * 1000 };
}

/** Decodes the first audio track to mono 16-bit PCM; startMs is relative to the first video frame. */
export function readAudio(path: string, videoStartMs: number, sampleRate = 44_100): { pcm: Int16Array; sampleRate: number; startMs: number } | null {
  const audio = streams(path).find((s) => s.codec_type === 'audio');
  if (!audio) return null;
  const raw = ffmpeg(['-i', path, '-map', '0:a:0', '-ac', '1', '-ar', String(sampleRate), '-f', 's16le', '-']);
  const pcm = new Int16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + (raw.length - (raw.length % 2))));
  return { pcm, sampleRate, startMs: Number(audio.start_time ?? 0) * 1000 - videoStartMs };
}

/** Bar edge and width of a still image (row 5% from the top). */
export function readStillBar(path: string): { barPx: number | null; width: number } {
  const still = streams(path).find((s) => s.codec_type === 'video');
  if (!still?.width || !still.height) throw new Error(`${path}: not an image`);
  const raw = ffmpeg(['-i', path, '-vf', `crop=${still.width}:2:0:${stripRow(still.height)}`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  return { barPx: barLeftEdge(new Uint8Array(raw.buffer, raw.byteOffset, still.width * 3)), width: still.width };
}

/** Measures one capture: the clip, its still and the key frame time the plugin reported. */
export function measureCapture(name: string, clipPath: string, stillPath: string, keyFrameTimeMs: number): CaptureMeasurement {
  const { frames, width, videoStartMs } = readFrames(clipPath);
  const audio = readAudio(clipPath, videoStartMs);
  const flashes = flashOnsetsMs(frames);
  const beeps = audio ? toneOnsetsMs(audio.pcm, audio.sampleRate, audio.startMs) : [];
  const offsetsMs = pairOffsetsMs(flashes, beeps);
  const still = readStillBar(stillPath);
  const keyFrame = frameAt(frames, keyFrameTimeMs);
  const keyFrameErrorMs = still.barPx === null || keyFrame.barPx === null ? null : barTimeDifferenceMs(still.barPx, still.width, keyFrame.barPx, width);
  const worst = offsetsMs.length ? offsetsMs.reduce((w, o) => (Math.abs(o) > Math.abs(w) ? o : w)) : null;
  const last = frames[frames.length - 1];
  return {
    name,
    durationMs: last ? last.ptsMs : 0,
    flashes,
    beeps,
    offsetsMs,
    worstOffsetMs: worst,
    keyFrameErrorMs,
    frameIntervalMs: frameIntervalMs(frames),
  };
}
