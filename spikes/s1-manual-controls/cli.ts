/**
 * node s1-manual-controls/cli.ts <dir>
 * Reads s1-characteristics.json and s1-sweep.json (pulled from the emulator) and prints Markdown tables
 * for docs/research/spikes.md and docs/specs/capability-matrix.md.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { camerasMarkdown, summarizeCharacteristics, summarizeSweep, sweepMarkdown, type CharacteristicsDump, type SweepRow } from './summarize.ts';

const dir = path.resolve(process.argv[2] ?? '.');
const dump = JSON.parse(readFileSync(path.join(dir, 's1-characteristics.json'), 'utf8')) as CharacteristicsDump;
const sweep = JSON.parse(readFileSync(path.join(dir, 's1-sweep.json'), 'utf8')) as { rows: SweepRow[] };
console.log(`Device: ${JSON.stringify(dump.device)}\n`);
console.log(camerasMarkdown(summarizeCharacteristics(dump)));
const { verdicts, controls } = summarizeSweep(sweep.rows);
console.log('\n' + sweepMarkdown(verdicts) + '\n');
for (const c of controls) console.log(`camera ${c.camera} ${c.control}: ${c.tracking}/${c.values} track the request (worst error ${c.worstErrorPct === null ? 'n/a' : c.worstErrorPct.toFixed(1) + '%'})`);
