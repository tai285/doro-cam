# Spikes

Measurement code for the phase 0 spikes. Results and decisions are in [docs/research/spikes.md](../docs/research/spikes.md). Nothing here is imported by production code. Run everything inside WSL (see CLAUDE.md), after `source scripts/dev-env.sh`.

| Spike | Where | How to run |
|---|---|---|
| S1 manual controls | `packages/doro_camera/android/src/androidTest/.../SpikeMeasurementsInstrumentedTest.kt` (capture), `s1-manual-controls/` (summary) | `bash spikes/android-run.sh`, then `pnpm --filter @doro/spikes s1:summarize out/android` |
| S2 preview shader parity | `apps/mobile/integration_test/profile_shader_parity_test.dart` | from `apps/mobile`: `flutter test integration_test/profile_shader_parity_test.dart -d emulator-5554` (prints `S2_PARITY` rows) |
| S3 Motion sync | the same instrumented test, `s3-motion-sync/` (analyzer) | `bash spikes/android-run.sh`, then `pnpm --filter @doro/spikes s3:analyze out/android/s3` |
| S4 resumable uploads | `apps/mobile/test/integration/real_api_test.dart` (the 200 MB test) | from `apps/mobile`: `flutter test test/integration/real_api_test.dart` (needs `pnpm infra:up`) |
| S5 queue durability | `s5-queue-durability/` | `bash spikes/s5-queue-durability/kill_loop.sh 200 <workdir>` (needs `pnpm infra:up`) |
| S6 transcode isolation | `s6-transcode-isolation/` | start the test API server, then `S6_API_URL=http://127.0.0.1:<port>/readyz node s6-transcode-isolation/cli.ts <workdir>` from `spikes/` (needs ffmpeg and Docker) |
| S7 LUT parity | `s7-lut-parity/` | from `spikes/s7-lut-parity`: `flutter test` |

Tool tests: `pnpm --filter @doro/spikes test` (TypeScript), `flutter test` in `s5-queue-durability/` and `s7-lut-parity/`.

`out/` is scratch output and is not committed. `results/` holds the measurements the spike results cite.

If Postgres from `pnpm infra:up` cannot publish port 5432 because something else on the machine already uses it, start a throwaway one on another port and point `DATABASE_URL` at it, as the 2026-12-19 runs did:

```bash
docker run -d --rm --name doro-spike-pg -e POSTGRES_USER=doro -e POSTGRES_PASSWORD=doro_dev_password \
  -e POSTGRES_DB=doro -p 127.0.0.1:55432:5432 postgres:17-alpine
export DATABASE_URL=postgres://doro:doro_dev_password@127.0.0.1:55432/doro
```
