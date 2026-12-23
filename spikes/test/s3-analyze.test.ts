// Spike S3 analyzer: pure functions on synthetic inputs. [MOT-002] [MOT-009]
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  barLeftEdge,
  barTimeDifferenceMs,
  flashOnsetsMs,
  frameAt,
  frameIntervalMs,
  isBarColour,
  pairOffsetsMs,
  rowMedianLuma,
  runPasses,
  summarize,
  toneOnsetsMs,
  type CaptureMeasurement,
  type FrameSample,
} from '../s3-motion-sync/analyze.ts';

function row(width: number, fill: [number, number, number], bar?: { x: number; w: number }): Uint8Array {
  const out = new Uint8Array(width * 3);
  for (let x = 0; x < width; x++) {
    const inBar = bar !== undefined && x >= bar.x && x < bar.x + bar.w;
    const [r, g, b] = inBar ? [230, 160, 40] : fill;
    out.set([r, g, b], x * 3);
  }
  return out;
}

const frame = (ptsMs: number, luma: number, barPx: number | null = null): FrameSample => ({ ptsMs, luma, barPx });

describe('bar detection', () => {
  test('recognises the synthetic bar colour and not the background or the flash', () => {
    assert.equal(isBarColour(230, 160, 40), true);
    assert.equal(isBarColour(40, 90, 140), false);
    assert.equal(isBarColour(255, 255, 255), false);
  });

  test('finds the left edge on the background and on a white flash', () => {
    assert.equal(barLeftEdge(row(640, [40, 90, 140], { x: 123, w: 53 })), 123);
    assert.equal(barLeftEdge(row(640, [255, 255, 255], { x: 7, w: 53 })), 7);
  });

  test('a bar clipped at the right edge still has a left edge; a bar at x = 0 is found', () => {
    assert.equal(barLeftEdge(row(640, [40, 90, 140], { x: 630, w: 53 })), 630);
    assert.equal(barLeftEdge(row(640, [40, 90, 140], { x: 0, w: 53 })), 0);
  });

  test('ignores isolated noise pixels and returns null without a bar', () => {
    const r = row(100, [40, 90, 140]);
    r.set([230, 160, 40], 10 * 3);
    assert.equal(barLeftEdge(r), null);
    assert.equal(barLeftEdge(row(100, [40, 90, 140])), null);
  });

  test('row median luma ignores the bar', () => {
    assert.ok(rowMedianLuma(row(640, [255, 255, 255], { x: 0, w: 53 })) > 250);
    assert.ok(rowMedianLuma(row(640, [40, 90, 140], { x: 0, w: 53 })) < 100);
    assert.throws(() => rowMedianLuma(new Uint8Array(0)));
  });
});

describe('onsets', () => {
  test('flash onsets skip a flash already on in the first frame', () => {
    const frames = [frame(0, 250), frame(33, 250), frame(66, 60), frame(100, 255), frame(133, 255), frame(166, 60), frame(1100, 255)];
    assert.deepEqual(flashOnsetsMs(frames), [100, 1100]);
  });

  test('tone onsets are found to the millisecond and a tone at the start is skipped', () => {
    const rate = 44_100;
    const pcm = new Int16Array(rate * 2);
    const beep = (fromMs: number, toMs: number) => {
      for (let i = Math.round((fromMs * rate) / 1000); i < Math.round((toMs * rate) / 1000); i++) pcm[i] = Math.round(12_000 * Math.sin((2 * Math.PI * 1000 * i) / rate));
    };
    beep(0, 100);
    beep(1000, 1100);
    beep(1500, 1600);
    const onsets = toneOnsetsMs(pcm, rate, 20);
    assert.equal(onsets.length, 2);
    assert.ok(Math.abs(onsets[0]! - 1020) <= 1.5, `${onsets[0]}`);
    assert.ok(Math.abs(onsets[1]! - 1520) <= 1.5, `${onsets[1]}`);
  });

  test('pairs each flash with its nearest beep and drops flashes with no beep near', () => {
    assert.deepEqual(pairOffsetsMs([100, 1100, 2100], [130, 1090]), [30, -10, -1010].filter((o) => Math.abs(o) <= 300));
    assert.deepEqual(pairOffsetsMs([100], []), []);
  });
});

describe('key frame alignment', () => {
  test('bar positions in different widths compare modulo their common period', () => {
    // t = 1000 ms: still 1600 px wide -> x = 250; clip 640 px wide -> x = 250
    assert.equal(barTimeDifferenceMs(250, 1600, 250, 640), 0);
    // t = 3000 ms: still x = 750, clip x = 3000/4 % 640 = 110
    assert.equal(barTimeDifferenceMs(750, 1600, 110, 640), 0);
    // clip one frame (8 px = 32 ms) later
    assert.equal(barTimeDifferenceMs(750, 1600, 118, 640), 32);
    // clip earlier, across the wrap
    assert.equal(barTimeDifferenceMs(2, 1600, 636, 640), -24);
  });

  test('frameAt picks the frame on screen at a time; frameIntervalMs is the median gap', () => {
    const frames = [frame(0, 0), frame(33, 0), frame(66, 0), frame(100, 0)];
    assert.equal(frameAt(frames, 50).ptsMs, 33);
    assert.equal(frameAt(frames, -5).ptsMs, 0);
    assert.equal(frameAt(frames, 1000).ptsMs, 100);
    assert.equal(frameIntervalMs(frames), 33);
    assert.throws(() => frameAt([], 0));
    assert.throws(() => frameIntervalMs([frame(0, 0)]));
  });
});

describe('verdict', () => {
  const ok: CaptureMeasurement = { name: 'a', durationMs: 3000, flashes: [100], beeps: [110], offsetsMs: [10], worstOffsetMs: 10, keyFrameErrorMs: 20, frameIntervalMs: 33.3 };

  test('a run passes within 45 ms and one frame, and fails with a reason otherwise', () => {
    assert.deepEqual(runPasses(ok), { ok: true });
    assert.match(runPasses({ ...ok, offsetsMs: [50], worstOffsetMs: 50 }).reason!, /A\/V offset 50.0 ms/);
    assert.match(runPasses({ ...ok, offsetsMs: [], worstOffsetMs: null }).reason!, /no flash\/beep pair/);
    assert.match(runPasses({ ...ok, keyFrameErrorMs: null }).reason!, /could not be located/);
    assert.match(runPasses({ ...ok, keyFrameErrorMs: -40 }).reason!, /key frame off by -40.0 ms/);
  });

  test('the spike passes with 19 of 20 good runs and fails with 18', () => {
    const bad = { ...ok, offsetsMs: [80], worstOffsetMs: 80 };
    const nineteen = [...Array.from({ length: 19 }, () => ok), bad];
    const s = summarize(nineteen);
    assert.equal(s.passed, true);
    assert.equal(s.passing, 19);
    assert.equal(s.failures.length, 1);
    assert.equal(s.offsetMaxAbsMs, 80);
    assert.equal(summarize([...Array.from({ length: 18 }, () => ok), bad, bad]).passed, false);
    assert.equal(summarize([]).passed, false);
  });
});
