/**
 * node s3-motion-sync/cli.ts <dir>
 * <dir> holds manifest.json written by SpikeMeasurementsInstrumentedTest (pulled from the emulator) and the
 * clips and stills it names. Prints a JSON summary and exits 1 if the S3 criteria are not met.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { summarize, type CaptureMeasurement } from './analyze.ts';
import { measureCapture } from './media.ts';

interface ManifestCapture {
  name: string;
  motion: string;
  still: string;
  keyFrameTimeMs: number;
}

const dir = path.resolve(process.argv[2] ?? '.');
const manifest = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as { captures: ManifestCapture[] } & Record<string, unknown>;
const measurements: CaptureMeasurement[] = manifest.captures.map((c) =>
  measureCapture(c.name, path.join(dir, path.basename(c.motion)), path.join(dir, path.basename(c.still)), c.keyFrameTimeMs),
);
const { captures: _captures, ...device } = manifest;
const summary = summarize(measurements);
const report = { device, summary, measurements };
writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ device, summary }, null, 2));
if (!summary.passed) process.exitCode = 1;
