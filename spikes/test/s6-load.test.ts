// Spike S6 load generator and latency analyzer. [NFR-013]
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, test } from 'node:test';
import { degradation, latencyStats, parseDockerMemMiB, parseVmRssMiB, runLoad, type LatencyStats } from '../s6-transcode-isolation/load.ts';

describe('runLoad', () => {
  test('drives a real HTTP server with the given concurrency and counts errors', async () => {
    let inFlight = 0;
    let peak = 0;
    let n = 0;
    const server = http.createServer((_req, res) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      n++;
      setTimeout(() => {
        inFlight--;
        res.writeHead(n % 10 === 0 ? 503 : 200);
        res.end('ok');
      }, 5);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    try {
      const result = await runLoad({ url: `http://127.0.0.1:${port}/`, concurrency: 4, durationMs: 300 });
      assert.ok(result.latenciesMs.length > 20, `${result.latenciesMs.length} requests`);
      assert.ok(result.errors > 0, 'every tenth response is a 503');
      assert.deepEqual(result.errorKinds, { 'status 503': result.errors });
      assert.equal(peak, 4);
      assert.ok(result.latenciesMs.every((l) => l >= 4));
    } finally {
      server.close();
    }
  });

  test('a failing fetch counts as an error and the loop still ends at the deadline', async () => {
    let t = 0;
    const result = await runLoad({ url: 'http://x', concurrency: 2, durationMs: 10, now: () => (t += 1), fetchImpl: (() => Promise.reject(new Error('down'))) as typeof fetch });
    assert.equal(result.latenciesMs.length, 0);
    assert.ok(result.errors > 0);
    assert.deepEqual(result.errorKinds, { Error: result.errors });
    assert.throws(() => latencyStats(result), /no successful requests/);
  });
});

describe('analysis', () => {
  const stats = (p95Ms: number, errors = 0): LatencyStats => ({ requests: 100, errors, rps: 50, p50Ms: 1, p95Ms, p99Ms: p95Ms });

  test('latencyStats uses nearest-rank percentiles and requests per second', () => {
    const s = latencyStats({ latenciesMs: Array.from({ length: 100 }, (_, i) => i + 1), errors: 3, errorKinds: { 'status 503': 3 }, durationMs: 2000 });
    assert.equal(s.p50Ms, 51);
    assert.equal(s.p95Ms, 96);
    assert.equal(s.p99Ms, 100);
    assert.equal(s.rps, 50);
    assert.equal(s.errors, 3);
  });

  test('passes below 20% p95 degradation with no errors, fails otherwise', () => {
    assert.equal(degradation(stats(10), stats(11.9)).passes, true);
    assert.equal(degradation(stats(10), stats(12)).passes, false);
    assert.equal(degradation(stats(10), stats(12)).degradationPct, 20);
    const withErrors = degradation(stats(10), stats(10, 1));
    assert.equal(withErrors.passes, false);
    assert.ok(Math.abs(withErrors.errorRatePct - 100 / 101) < 1e-9);
    assert.ok(degradation(stats(10), stats(5)).degradationPct < 0);
  });

  test('parses docker stats and /proc memory figures', () => {
    assert.equal(parseDockerMemMiB('512MiB / 2GiB'), 512);
    assert.equal(parseDockerMemMiB('1.5GiB / 2GiB'), 1536);
    assert.equal(parseDockerMemMiB('2048KiB / 2GiB'), 2);
    assert.equal(parseDockerMemMiB('--'), null);
    assert.equal(parseVmRssMiB('Name:\tffmpeg\nVmRSS:\t  204800 kB\n'), 200);
    assert.equal(parseVmRssMiB('Name:\tzombie\n'), null);
  });
});
