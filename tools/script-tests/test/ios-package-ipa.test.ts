import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const script = path.join(repoRoot, 'scripts', 'ios-package-ipa.sh');
const tempDirs: string[] = [];

after(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Writes a minimal release-shaped Runner.app and returns its path and the .ipa path next to it. */
function bundle(extra: Record<string, string> = {}): { app: string; ipa: string } {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ios-ipa-'));
  tempDirs.push(dir);
  const app = path.join(dir, 'Runner.app');
  const files: Record<string, string> = {
    'Info.plist': '<plist/>',
    Runner: 'executable',
    'Frameworks/App.framework/App': 'compiled dart',
    ...extra,
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(app, name)), { recursive: true });
    writeFileSync(path.join(app, name), text);
  }
  return { app, ipa: path.join(dir, 'out', 'doro-cam.ipa') };
}

function run(...args: string[]) {
  return spawnSync('bash', [script, ...args], { encoding: 'utf8' });
}

function entries(ipa: string): string[] {
  const code = 'import json,sys,zipfile\nprint(json.dumps(zipfile.ZipFile(sys.argv[1]).namelist()))';
  const result = spawnSync('python3', ['-c', code, ipa], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout) as string[];
}

describe('scripts/ios-package-ipa.sh', () => {
  it('packs the bundle under Payload/, the layout iOS installers expect', () => {
    const { app, ipa } = bundle();
    const result = run(app, ipa);
    assert.equal(result.status, 0, result.stderr);
    const names = entries(ipa);
    assert.ok(names.includes('Payload/Runner.app/Info.plist'));
    assert.ok(names.includes('Payload/Runner.app/Runner'));
    assert.ok(names.includes('Payload/Runner.app/Frameworks/App.framework/App'));
    assert.ok(names.every((name) => name.startsWith('Payload/')));
  });

  it('replaces an older .ipa instead of adding to it', () => {
    const first = bundle({ 'old.txt': 'old' });
    assert.equal(run(first.app, first.ipa).status, 0);
    const second = bundle();
    assert.equal(run(second.app, first.ipa).status, 0);
    assert.ok(!entries(first.ipa).includes('Payload/Runner.app/old.txt'));
  });

  it('refuses a debug build, which does not open from the home screen', () => {
    const { app, ipa } = bundle({ 'Frameworks/App.framework/flutter_assets/kernel_blob.bin': 'kernel' });
    const result = run(app, ipa);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /is a debug build/);
    assert.equal(existsSync(ipa), false);
  });

  it('[NFR-016] refuses a build that contains the synthetic camera', () => {
    const { app, ipa } = bundle({ Runner: 'xx dorocam.synthetic-camera.v1 xx' });
    const result = run(app, ipa);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /leaked into/);
    assert.equal(existsSync(ipa), false);
  });

  it('refuses a bundle without its executable', () => {
    const { app, ipa } = bundle();
    rmSync(path.join(app, 'Runner'));
    const result = run(app, ipa);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /has no Runner/);
  });

  it('exits 2 for a missing bundle or bad arguments', () => {
    const { app } = bundle();
    assert.equal(run().status, 2);
    assert.equal(run(app, 'out.zip').status, 2);
    assert.equal(run(path.join(app, 'nope.app'), 'out.ipa').status, 2);
  });
});
