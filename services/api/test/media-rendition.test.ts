// Rendition size and encoder threads for motion and video transcodes (media-pipeline.md, spike S6).
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encoderThreads, probe, transcodeToWebMp4, webMp4Args } from '../src/modules/media/ffmpeg.ts';
import { makeVideo } from './helpers/video.ts';

describe('web renditions are capped at 1080p', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'doro-rendition-'));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const cases: Array<[string, string, number, number]> = [
    ['a 4K landscape clip fits 1920×1080', '3840x2160', 1920, 1080],
    ['a 4K portrait clip fits 1080×1920', '2160x3840', 1080, 1920],
    ['a 4:3 clip is limited by its height', '2880x2160', 1440, 1080],
    ['a small clip is never upscaled', '320x240', 320, 240],
    ['odd dimensions become even', '321x241', 320, 240],
  ];
  for (const [name, size, width, height] of cases) {
    it(`[MOT-006][VID-005][NFR-013] ${name}`, async () => {
      const input = path.join(dir, `${size}.mp4`);
      const output = path.join(dir, `${size}-web.mp4`);
      // 4:4:4 so the odd-sized source can be encoded at all
      await writeFile(input, await makeVideo({ size, seconds: 0.4, rate: 5, audio: false, pixFmt: 'yuv444p' }));
      await transcodeToWebMp4(input, output);
      const info = await probe(output);
      expect([info.width, info.height]).toEqual([width, height]);
    }, 60_000);
  }
});

describe('encoder threads', () => {
  it('[NFR-013] FFMPEG_THREADS limits the encoder to the worker container CPUs', () => {
    expect(encoderThreads('2')).toEqual(['-threads', '2']);
    for (const unset of [undefined, '', '0', '-1', '1.5', 'many']) {
      expect(encoderThreads(unset)).toEqual([]);
    }
  });

  it('[NFR-013] the thread option is applied to the video encoder', () => {
    const args = webMp4Args('in.mov', 'out.mp4', ['-threads', '3']);
    const at = args.indexOf('libx264');
    expect(args.slice(at, at + 3)).toEqual(['libx264', '-threads', '3']);
    expect(webMp4Args('in.mov', 'out.mp4', [])).not.toContain('-threads');
  });
});
