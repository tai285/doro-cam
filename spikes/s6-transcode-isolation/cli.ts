/**
 * Spike S6 experiment: API latency while the worker's transcode runs on the same host.
 *   S6_API_URL=http://127.0.0.1:3000/readyz node s6-transcode-isolation/cli.ts <workdir>
 * Needs ffmpeg and (for the docker variant) Docker. Generates a 4K HEVC source in <workdir> if missing, then
 * measures API latency with no transcode, with a plain ffmpeg, with `nice -n 19`, and inside a container
 * limited to 2 CPUs and 2 GiB. Writes <workdir>/s6-report.json.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { degradation, latencyStats, parseDockerMemMiB, parseVmRssMiB, runLoad, type LatencyStats } from './load.ts';

const dir = path.resolve(process.argv[2] ?? '.');
const url = process.env.S6_API_URL ?? 'http://127.0.0.1:3000/readyz';
const seconds = Number(process.env.S6_SOURCE_SECONDS ?? 60);
const loadMs = Number(process.env.S6_LOAD_MS ?? 30_000);
const concurrency = Number(process.env.S6_CONCURRENCY ?? 16);
const source = path.join(dir, 'source-4k-hevc.mp4');

/** The worker's arguments (services/api/src/modules/media/ffmpeg.ts transcodeToWebMp4), copied for the experiment. */
const transcodeArgs = (input: string, output: string, progress: string) => [
  '-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-progress', progress,
  '-i', input, '-map', '0:v:0', '-map', '0:a:0?', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
  '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k',
  '-movflags', '+faststart', '-map_metadata', '-1', output,
];

/** The candidate fix: the 1080p cap media-pipeline.md describes, and as many encoder threads as the container has CPUs. */
const cappedArgs = (input: string, output: string, progress: string) =>
  transcodeArgs(input, output, progress).map((arg) =>
    arg === 'scale=trunc(iw/2)*2:trunc(ih/2)*2' ? "scale='min(1920,iw)':-2" : arg,
  ).flatMap((arg) => (arg === 'libx264' ? [arg, '-threads', '2'] : [arg]));

function generateSource(): void {
  if (existsSync(source)) return;
  // Write to a temporary name and rename, so an interrupted run never leaves a truncated source behind.
  const partial = `${source}.partial.mp4`;
  console.log(`generating ${seconds}s of 4K HEVC (noisy test pattern) at ${source} ...`);
  const r = spawnSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `testsrc2=s=3840x2160:r=30:d=${seconds},noise=alls=12:allf=t`,
    '-f', 'lavfi', '-i', `sine=f=440:sample_rate=48000:d=${seconds}`,
    '-c:v', 'libx265', '-preset', 'ultrafast', '-b:v', '240M', '-maxrate', '240M', '-bufsize', '480M', '-tag:v', 'hvc1',
    '-c:a', 'aac', '-shortest', partial,
  ], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('could not generate the source');
  renameSync(partial, source);
}

function framesDone(progressFile: string): number {
  if (!existsSync(progressFile)) return 0;
  const all = [...readFileSync(progressFile, 'utf8').matchAll(/^frame=(\d+)/gm)];
  return all.length ? Number(all[all.length - 1]![1]) : 0;
}

interface Variant {
  name: string;
  start(output: string, progress: string): ChildProcess | null;
  memoryMiB(child: ChildProcess): number | null;
  stop(child: ChildProcess): void;
}

const hostRss = (child: ChildProcess) => {
  try {
    return parseVmRssMiB(readFileSync(`/proc/${child.pid}/status`, 'utf8'));
  } catch {
    return null;
  }
};

const container = 'doro-s6-transcode';
const only = process.env.S6_ONLY; // run the baseline plus variants whose name contains this text
const allVariants: Variant[] = [
  { name: 'baseline (no transcode)', start: () => null, memoryMiB: () => null, stop: () => undefined },
  {
    name: 'ffmpeg, no limits',
    start: (o, p) => spawn('ffmpeg', transcodeArgs(source, o, p), { stdio: 'ignore' }),
    memoryMiB: hostRss,
    stop: (c) => c.kill('SIGKILL'),
  },
  {
    name: 'ffmpeg under nice -n 19',
    start: (o, p) => spawn('nice', ['-n', '19', 'ffmpeg', ...transcodeArgs(source, o, p)], { stdio: 'ignore' }),
    // nice execs ffmpeg in place, so the pid is ffmpeg's
    memoryMiB: hostRss,
    stop: (c) => c.kill('SIGKILL'),
  },
  dockerVariant('ffmpeg in Docker, --cpus=2 --memory=2g', transcodeArgs),
  dockerVariant('ffmpeg in Docker, --cpus=2 --memory=2g, 1080p cap, 2 threads', cappedArgs),
];

function dockerVariant(name: string, args: typeof transcodeArgs): Variant {
  return {
    name,
    start: (o, p) => {
      spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' });
      const rel = (f: string) => `/work/${path.basename(f)}`;
      return spawn('docker', ['run', '--rm', '--name', container, '--cpus=2', '--memory=2g', '-v', `${dir}:/work`, 'doro-s6-ffmpeg', ...args(rel(source), rel(o), rel(p))], { stdio: 'ignore' });
    },
    memoryMiB: () => {
      const r = spawnSync('docker', ['stats', '--no-stream', '--format', '{{.MemUsage}}', container]);
      return r.status === 0 ? parseDockerMemMiB(r.stdout.toString()) : null;
    },
    stop: () => {
      spawnSync('docker', ['kill', container], { stdio: 'ignore' });
    },
  };
}

function buildImage(): void {
  const r = spawnSync('docker', ['build', '-t', 'doro-s6-ffmpeg', '-'], { input: 'FROM node:24-alpine\nRUN apk add --no-cache ffmpeg\nENTRYPOINT ["ffmpeg"]\n', stdio: ['pipe', 'inherit', 'inherit'] });
  if (r.status !== 0) throw new Error('docker build failed');
}

const variants = allVariants.filter((v, i) => i === 0 || only === undefined || v.name.includes(only));

async function main() {
  generateSource();
  buildImage();
  const report: Record<string, unknown>[] = [];
  let baseline: LatencyStats | null = null;
  // warm the API so JIT and connection pools do not count against the baseline
  await runLoad({ url, concurrency, durationMs: 5000 });
  for (const v of variants) {
    const output = path.join(dir, 'out.mp4');
    const progress = path.join(dir, 'progress.txt');
    writeFileSync(progress, '');
    const child = v.start(output, progress);
    const memory: number[] = [];
    let sampling = true;
    const sampler = (async () => {
      while (sampling) {
        const m = child ? v.memoryMiB(child) : null;
        if (m !== null) memory.push(m);
        await sleep(1000);
      }
    })();
    if (child) await sleep(5000); // let the transcode reach full speed
    const framesBefore = framesDone(progress);
    const result = await runLoad({ url, concurrency, durationMs: loadMs });
    const framesAfter = framesDone(progress);
    sampling = false;
    await sampler;
    if (child) {
      v.stop(child);
      await sleep(1500);
    }
    const stats = latencyStats(result);
    if (child && framesAfter <= framesBefore) throw new Error(`${v.name}: the transcode made no progress, so this run measures nothing`);
    if (!baseline) baseline = stats;
    const entry = {
      variant: v.name,
      stats,
      errorKinds: result.errorKinds,
      vsBaseline: child ? degradation(baseline, stats) : null,
      transcodeFps: child ? ((framesAfter - framesBefore) / loadMs) * 1000 : null,
      peakMemoryMiB: memory.length ? Math.max(...memory) : null,
    };
    console.log(JSON.stringify(entry));
    report.push(entry);
  }
  const meta = { url, concurrency, loadMs, source: { path: source, bytes: statSync(source).size, seconds }, cpus: (await import('node:os')).cpus().length };
  writeFileSync(path.join(dir, only === undefined ? 's6-report.json' : 's6-report-only.json'), JSON.stringify({ meta, report }, null, 2));
  console.log(JSON.stringify(meta));
}

await main();
