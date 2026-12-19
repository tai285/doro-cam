import { spawnSync } from 'node:child_process';

/** Runs ffmpeg with the given arguments and returns stdout as raw bytes. Throws with stderr on failure. */
export function ffmpeg(args: readonly string[], maxBuffer = 1024 * 1024 * 1024): Buffer {
  const result = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args], { maxBuffer });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`ffmpeg ${args.join(' ')} failed: ${result.stderr.toString()}`);
  return result.stdout;
}

/** Runs ffprobe and returns its JSON output. */
export function ffprobeJson(args: readonly string[]): unknown {
  const result = spawnSync('ffprobe', ['-v', 'error', '-of', 'json', ...args], { maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`ffprobe ${args.join(' ')} failed: ${result.stderr.toString()}`);
  return JSON.parse(result.stdout.toString()) as unknown;
}
