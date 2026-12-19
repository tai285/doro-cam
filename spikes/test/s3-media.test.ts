// Spike S3 analyzer on media generated with ffmpeg, so the decoding path is tested end to end. [MOT-002]
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { ffmpeg } from '../lib/ffmpeg.ts';
import { measureCapture, readAudio, readFrames, readStillBar } from '../s3-motion-sync/media.ts';

let dir = '';
before(() => {
  dir = mkdtempSync(path.join(tmpdir(), 's3-media-'));
});
after(() => rmSync(dir, { recursive: true, force: true }));

/** A clip like the synthetic camera's: flash and beep every second, the beep `audioLagMs` late. */
function clip(name: string, audioLagMs: number, size = '640x480'): string {
  const out = path.join(dir, name);
  const lag = audioLagMs / 1000;
  const [width, height] = size.split('x').map(Number) as [number, number];
  const barWidth = Math.round(width / 12);
  ffmpeg([
    '-f', 'lavfi', '-i',
    // drawbox cannot move with t, so the bar is an overlay evaluated per frame
    `color=c=0x285a8c:s=${size}:r=30:d=3.2,drawbox=enable='lt(mod(t\\,1)\\,0.1)':x=0:y=0:w=iw:h=ih:color=white:t=fill[bg];` +
      `color=c=0xE6A028:s=${barWidth}x${height}:r=30:d=3.2[bar];[bg][bar]overlay=x='mod(t*250\\,W)':y=0:eval=frame:shortest=1[out0]`,
    '-f', 'lavfi', '-i',
    `aevalsrc='if(gte(t\\,${lag})*lt(mod(t-${lag}\\,1)\\,0.1)\\,0.37*sin(2*PI*1000*t)\\,0)':s=44100:d=3.2`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '15', '-c:a', 'aac', '-b:a', '128k', '-shortest', '-y', out,
  ]);
  return out;
}

/** A still drawn at synthetic time `tMs` (no flash, like the synthetic camera's stills). */
function still(name: string, tMs: number, width = 1600, height = 1200): string {
  const out = path.join(dir, name);
  const x = (tMs / 4) % width;
  ffmpeg(['-f', 'lavfi', '-i', `color=c=0x285a8c:s=${width}x${height}:d=0.04,drawbox=x=${x}:y=0:w=${width / 12}:h=${height}:color=0xE6A028:t=fill`, '-frames:v', '1', '-q:v', '3', '-y', out]);
  return out;
}

describe('decoding generated media', () => {
  test('frames carry timestamps, flash luma and the bar position', () => {
    const { frames, width } = readFrames(clip('frames.mp4', 0));
    assert.equal(width, 640);
    assert.ok(frames.length >= 90, `${frames.length} frames`);
    assert.ok(Math.abs(frames[30]!.ptsMs - 1000) < 1);
    assert.ok(frames[30]!.luma > 200, 'flash at 1.0 s');
    assert.ok(frames[10]!.luma < 120, 'no flash at 0.33 s');
    // at t = 0.333 s the bar is at 83 px
    assert.ok(Math.abs(frames[10]!.barPx! - 83) <= 2, `${frames[10]!.barPx}`);
  });

  test('audio decodes to PCM aligned with the first video frame', () => {
    const file = clip('audio.mp4', 0);
    const { videoStartMs } = readFrames(file);
    const audio = readAudio(file, videoStartMs)!;
    assert.equal(audio.sampleRate, 44_100);
    assert.ok(audio.pcm.length > 44_100 * 3);
  });

  test('a still without audio or video track reports what it has', () => {
    const s = readStillBar(still('bar.jpg', 1000));
    assert.equal(s.width, 1600);
    assert.ok(Math.abs(s.barPx! - 250) <= 2);
    assert.equal(readAudio(still('noaudio.jpg', 0), 0), null);
  });
});

describe('measuring a capture', () => {
  test('recovers an in-sync clip as about 0 ms and the matching key frame', () => {
    const m = measureCapture('sync', clip('sync.mp4', 0), still('sync.jpg', 1500), 1500);
    assert.ok(m.offsetsMs.length >= 2, JSON.stringify(m));
    for (const o of m.offsetsMs) assert.ok(Math.abs(o) <= 12, `offset ${o}`);
    assert.ok(Math.abs(m.keyFrameErrorMs!) <= m.frameIntervalMs, `key ${m.keyFrameErrorMs}`);
  });

  test('recovers a 40 ms audio lag within the measurement error', () => {
    const m = measureCapture('lag', clip('lag.mp4', 40), still('lag.jpg', 2000), 2000);
    for (const o of m.offsetsMs) assert.ok(Math.abs(o - 40) <= 12, `offset ${o}`);
  });

  test('detects a key frame that is 200 ms away from the still', () => {
    const m = measureCapture('late', clip('late.mp4', 0), still('late.jpg', 1300), 1500);
    assert.ok(Math.abs(m.keyFrameErrorMs! - 200) <= 40, `key ${m.keyFrameErrorMs}`);
  });
});
