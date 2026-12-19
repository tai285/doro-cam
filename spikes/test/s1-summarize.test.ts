// Spike S1 dump parser and sweep analyzer. [CAM-004] [CAM-010] [CAM-050]
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { camerasMarkdown, judgeRow, summarizeCamera, summarizeCharacteristics, summarizeSweep, sweepMarkdown, type SweepRow } from '../s1-manual-controls/summarize.ts';

const back = {
  id: '0',
  physicalOf: null,
  keys: {
    'android.lens.facing': 1,
    'android.info.supportedHardwareLevel': 1,
    'android.request.availableCapabilities': [0, 1, 2, 5, 11],
    'android.sensor.info.sensitivityRange': [100, 1600],
    'android.sensor.info.exposureTimeRange': [13611, 10000000000],
    'android.control.aeCompensationRange': [-6, 6],
    'android.control.aeCompensationStep': 0.3333333,
    'android.lens.info.minimumFocusDistance': 10,
    'android.lens.info.availableFocalLengths': [5.0],
    'android.lens.info.availableApertures': [2.8],
    'android.control.zoomRatioRange': [1, 10],
    'android.control.awbAvailableModes': [0, 1, 2, 5, 99],
  },
};
const physical = { id: '2', physicalOf: '0', keys: { 'android.lens.facing': 1 } };
const legacyFront = { id: '1', physicalOf: null, keys: { 'android.lens.facing': 0, 'android.info.supportedHardwareLevel': 2, 'android.control.aeCompensationRange': [0, 0], 'android.control.aeCompensationStep': 0, 'android.lens.info.minimumFocusDistance': 0, 'android.request.availableCapabilities': [0, 42] } };

describe('characteristics', () => {
  test('decodes level, capabilities, ranges and physical cameras', () => {
    const [c] = summarizeCharacteristics({ device: {}, cameras: [back, physical] });
    assert.equal(c!.hardwareLevel, 'FULL');
    assert.equal(c!.facing, 'back');
    assert.deepEqual(c!.capabilities, ['BACKWARD_COMPATIBLE', 'MANUAL_SENSOR', 'MANUAL_POST_PROCESSING', 'READ_SENSOR_SETTINGS', 'LOGICAL_MULTI_CAMERA']);
    assert.equal(c!.manualSensor, true);
    assert.deepEqual(c!.iso, [100, 1600]);
    assert.deepEqual(c!.exposureCompensation, { range: [-6, 6], step: 0.3333333 });
    assert.equal(c!.minFocusDiopters, 10);
    assert.deepEqual(c!.zoomRatio, [1, 10]);
    assert.deepEqual(c!.awbModes, ['off', 'auto', 'incandescent', 'daylight', 'mode99']);
    assert.deepEqual(c!.physicalIds, ['2']);
  });

  test('a fixed-focus LEGACY camera without compensation reports nulls, not zeros', () => {
    const c = summarizeCamera(legacyFront);
    assert.equal(c.hardwareLevel, 'LEGACY');
    assert.equal(c.facing, 'front');
    assert.equal(c.manualSensor, false);
    assert.equal(c.exposureCompensation, null);
    assert.equal(c.minFocusDiopters, null);
    assert.equal(c.iso, null);
    assert.deepEqual(c.capabilities, ['BACKWARD_COMPATIBLE', 'UNKNOWN_42']);
  });

  test('missing keys degrade to unknown and a malformed dump is rejected', () => {
    const c = summarizeCamera({ id: 'x', physicalOf: null, keys: { 'android.info.supportedHardwareLevel': 9 } });
    assert.equal(c.facing, 'unknown');
    assert.equal(c.hardwareLevel, 'UNKNOWN_9');
    assert.equal(summarizeCamera({ id: 'y', physicalOf: null, keys: {} }).hardwareLevel, 'UNKNOWN');
    assert.throws(() => summarizeCharacteristics({ device: {} } as never), /no cameras/);
  });

  test('renders a Markdown row per camera', () => {
    const md = camerasMarkdown(summarizeCharacteristics({ device: {}, cameras: [back, physical, legacyFront] }));
    assert.match(md, /\| 0 \| back \| FULL \| yes \| 100–1600 \|/);
    assert.match(md, /\| 2 \(physical of 0\) \|/);
    assert.match(md, /-2…2 \(step 0\.333\)/);
    assert.match(md, /\| 1 \| front \| LEGACY \| no \| — \|/);
  });
});

describe('sweep', () => {
  const row = (control: string, requested: number, applied: number | null): SweepRow => ({ camera: '0', facing: 'BACK', control, requested, appliedPreview: applied, appliedCapture: applied, mismatches: [] });

  test('applied values within tolerance track the request', () => {
    assert.equal(judgeRow(row('iso', 400, 400)).tracks, true);
    assert.equal(judgeRow(row('iso', 400, 419)).tracks, true);
    assert.equal(judgeRow(row('iso', 400, 430)).tracks, false);
    assert.equal(judgeRow(row('exposureBiasEv', 0, 0.1)).errorPct, 0.1);
    assert.equal(judgeRow(row('exposureBiasEv', 0, 0.1)).tracks, true);
    assert.equal(judgeRow(row('exposureTimeNs', 1_000_000, 1_090_000)).tracks, true);
    assert.equal(judgeRow(row('unknownControl', 10, 10.4)).tracks, true);
  });

  test('a value the device did not report never tracks', () => {
    const v = judgeRow(row('zoomRatio', 2, null));
    assert.equal(v.tracks, false);
    assert.equal(v.errorPct, null);
  });

  test('summarizes per camera and control with the worst error', () => {
    const { controls, verdicts } = summarizeSweep([row('iso', 100, 100), row('iso', 800, 900), row('zoomRatio', 2, null)]);
    assert.deepEqual(controls, [
      { camera: '0', control: 'iso', values: 2, tracking: 1, worstErrorPct: 12.5 },
      { camera: '0', control: 'zoomRatio', values: 1, tracking: 0, worstErrorPct: null },
    ]);
    const md = sweepMarkdown(verdicts);
    assert.match(md, /\| 0 \| iso \| 800 \| 900 \| 900 \| 12\.5% \| no \| — \|/);
    assert.match(md, /\| 0 \| zoomRatio \| 2 \| — \| — \| — \| no \| — \|/);
  });
});
