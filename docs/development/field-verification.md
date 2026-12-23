# Field Verification Log

Status: Living · Last updated: 2026-11-14 · Related: ADR-0013, [capability-matrix.md](../specs/capability-matrix.md)

Emulators and simulators verify **correctness**. Some facts can only come from real hardware, and one part of the product (iOS) can only be built on cloud macOS (ADR-0016). This log lists them so they are never silently assumed. Per ADR-0013, entries **do not block tasks**. They are run whenever a real device is available: the owner's Honor X9c or iPhone 12 Pro Max, or a device farm later.

When an entry is run, record the result, copy capability facts into [capability-matrix.md](../specs/capability-matrix.md), and open a fix task if behavior differs from the emulator.

## How to add an entry

Any task whose acceptance includes a hardware-only aspect adds a row here in the same change:

| ID | Source task | What to verify | Why it can't be emulated | Device(s) | Status | Result / date |
|---|---|---|---|---|---|---|

Status is `pending`, `pass`, `fail (task link)`, or `n/a`.

## Entries

| ID | Source task | What to verify | Why it can't be emulated | Device(s) | Status | Result / date |
|---|---|---|---|---|---|---|
| FV-001 | SPK-T-001 | Which manual controls the Honor X9c exposes and honours (hardware level, `MANUAL_SENSOR`, physical lenses) | OEM camera HAL behavior | Honor X9c | pending | — |
| FV-002 | SPK-T-001 | iPhone 12 Pro Max lens set and manual ranges | The Simulator has no camera | iPhone 12 Pro Max | pending | — |
| FV-003 | SPK-T-002 | Preview grading sustains ≥ 30 fps for 10 min (NFR-003) | Emulator GPU performance isn't representative | Honor X9c, iPhone | pending | — |
| FV-004 | SPK-T-003 | Motion clip A/V sync with a real microphone (clap test), plus battery and thermal cost of LIVE | Real audio path, battery, thermals | Honor X9c, iPhone | pending | — |
| FV-005 | SPK-T-004 | Background upload continues under MagicOS battery management after an app kill. The scheduler is `WorkmanagerBackgroundScheduler` (see FV-015) | OEM power management | Honor X9c | pending | — |
| FV-006 | CAM-T-005 | Shutter-to-saved latency baseline (NFR-004) | Real sensor pipeline timing | Honor X9c, iPhone | pending | — |
| FV-007 | SPK-T-007 | Preview vs capture color parity on real camera frames | Real sensor color | Honor X9c, iPhone | pending | — |
| FV-008 | iOS plugin | **iOS Swift plugin: build.** The whole `doro_camera` iOS implementation (AVFoundation engine, preview texture, Pigeon bridge) is written but has never been compiled. Verified only when `bash scripts/ios-ci.sh` (manual cloud macOS dispatch) builds it | No Mac; cloud macOS is manual-dispatch only (ADR-0016) | cloud macOS (`ios.yml`) | verified: cloud macOS run 43584089870 (commit 74ddd8c, Xcode 26.3) builds the plugin and app for the iOS 18.6 Simulator and the release build excludes the synthetic camera | — |
| FV-009 | iOS plugin | **iOS Swift core tests.** `DoroCameraCore` XCTests (capability probe, settings clamp, session state machine, motion ring buffer and clip planner, atomic output, still renderer with real CoreImage pixels, synthetic source) pass under `swift test` | No Mac | cloud macOS (`ios.yml` core job) | verified: `swift test` core job passes in run 43584089870 | — |
| FV-010 | iOS plugin | **iOS Simulator end to end** with the synthetic camera: preview texture, capture to Memory, Motion clip with audio/video sync (flash and beep), video recording, interruptions | The Simulator has no camera; the synthetic source stands in | cloud macOS (`ios.yml` simulator job) | partly verified: Simulator integration tests pass in run 43584089870 (synthetic camera listed, still capture, capture flow, smoke); preview texture, Motion clip A/V sync and video recording on the Simulator are not asserted there yet | — |
| FV-011 | iOS plugin | Real iPhone: manual ISO/shutter/focus/white balance honoured and reported, lens switching, HEIC/DNG capture, GPS in EXIF only when enabled, interruptions (call, another app), thermal behaviour of the Live buffer | Real camera pipeline | iPhone 12 Pro Max | pending | — |
| FV-012 | iOS plugin | Motion clip quality and memory: the Live buffer keeps about 2 s of frames at 15 fps and 960 px long edge (about 60 MB), so clips are lower resolution than the stills. Check memory pressure and clip quality on a real device | Real memory limits and encoder | iPhone 12 Pro Max | pending | — |
| FV-013 | full-stack scenario | The Android app against the API over a real network: TLS, mobile data and flaky links, a public hostname instead of `10.0.2.2` and loopback storage, uploads of full-size originals and long Motion clips | The scenario runs the emulator against the same machine over plain HTTP with tiny synthetic media | Honor X9c, a deployed API | pending | — |
| FV-014 | full-stack scenario | The same scenario with the iOS app (sign-up, photo, Motion Memory, back-up, web dashboard) | No Mac; `ios.yml` does not run the stack | iPhone 12 Pro Max, cloud macOS | pending: not run | — |
| FV-015 | background sync scheduler | **Android background passes on a real phone.** Queue a Memory, kill the app, and check that WorkManager starts `runBackgroundSyncPass` (the periodic `doro.sync.periodic` every ~30 min and the `doro.sync.wakeup` one-off) and the upload completes; that it waits for Wi-Fi while "Upload on Wi-Fi only" is on and runs on mobile data when it is off; that it holds off below the low-battery level; and that a pass started while the app is open does not hit "database is locked" (two isolates share the SQLite file; `busy_timeout` is 5 s) or upload the same asset twice | WorkManager timing, Doze, app standby buckets and OEM battery managers are not reproduced by the emulator; the Dart side is only unit-tested against a fake scheduler | Honor X9c | pending | — |
| FV-016 | background sync scheduler | **iOS background refresh.** `AppDelegate.swift` (`WorkmanagerPlugin.registerPeriodicTask`) and the `BGTaskSchedulerPermittedIdentifiers` / `UIBackgroundModes` entries in `Info.plist` have never been compiled or run. Verify the build, that the `doro.sync.periodic` refresh task is granted by the system, and that a pass completes within iOS's time limit (it may be cut short; the queue resumes from persisted state) | No Mac (ADR-0016); iOS decides when background refresh runs and the Simulator does not reproduce it | iPhone 12 Pro Max, cloud macOS for the build | pending: not built or run | — |
| FV-017 | CAM-T-040 | **LIVE sound mute on real phones.** With LIVE on, mute sound in the LIVE menu, take a photo, and check that the motion clip has no audio track while the next un-muted photo has sound again without reopening the camera; with the microphone permission refused, check that the menu explains it and opens the system settings | The emulator and Simulator microphones are synthetic | Honor X9c, iPhone 12 Pro Max | pending (the iOS change builds and the Swift core and Simulator tests pass in cloud macOS run 50481920337) | — |
| FV-018 | CAM-T-041 | **Selectable aperture on a variable-aperture Android phone** (for example a Samsung Galaxy S9/S10 main camera): the Aperture control lists the f-numbers the lens reports, the chosen one appears in the capture result (`LENS_APERTURE`) and in the Memory metadata, and depth of field visibly changes | No emulator camera reports more than one aperture, and the owner's phones have fixed apertures (the Honor X9c is expected to show the read-only readout; to confirm under FV-001) | a variable-aperture Android phone or a device farm | pending | — |

## Installing builds on the owner's devices

- **Honor X9c:** build a debug APK locally in WSL (`cd apps/mobile && flutter build apk --debug`) and install it with `adb install` or by opening the APK.
- **iPhone 12 Pro Max:** build the unsigned `.ipa` in the cloud (`ios.yml` with `target=iphone-ipa`) and install it from Windows with Sideloadly and a free Apple Account ([local-development.md](local-development.md)). This route has not been tried on the phone yet, so iPhone entries stay `pending`.

## Spike field checklist (owner)

The phase 0 spikes ran on the Android Emulator and the host (see [spikes.md](../research/spikes.md)). These steps cover what only a real phone can answer. Each takes 5 to 20 minutes; record the result in the table above (`pass`, `fail`, or numbers) with the date. Use a debug build: the evidence files below come from the same instrumented measurements the emulator ran.

**Before you start (Honor X9c):** enable USB debugging, connect the phone to the PC, and check `adb devices` in WSL lists it (USB passthrough to WSL needs `usbipd`; running `adb` from Windows also works).

**Before you start (iPhone 12 Pro Max):** install the unsigned `.ipa` as described above. It is a release build, so steps that need a debug build cannot run on the iPhone, and it has no `API_URL`, so steps that back up or use the web dashboard cannot either.

### FV-001 · Honor X9c manual controls (S1), about 10 min
1. Stop the emulator (`adb emu kill`), connect only the Honor, then in WSL:
   ```bash
   C=com.dorocam.doro_camera.SpikeMeasurementsInstrumentedTest
   SPIKE_ON_DEVICE=1 SPIKE_CLASS="$C#s1DumpsAllCameraCharacteristics,$C#s1SweepsManualControlsAndRecordsAppliedValues" bash spikes/android-run.sh ~/fv-001
   ```
2. Send `~/fv-001/s1-characteristics.json` and `~/fv-001/s1-sweep.json` to the repo (`spikes/results/fv-001/`), or run `pnpm --filter @doro/spikes s1:summarize "$HOME/fv-001"` and paste the tables here.
3. Pass when every control the phone reports has 5 of 5 applied values within tolerance, or the mismatches are named in the `mismatches` column (CAM-050). Expect LIMITED or FULL, not the emulator's LEVEL_3.

### FV-002 · iPhone lens set and manual ranges (S1), about 10 min
1. Install the `.ipa` and open the camera on each lens (0.5×, 1×, 2.5×).
2. In the manual controls, note the ISO range, shutter range, EV range and whether manual focus and Kelvin appear on each lens.
3. Pass when the app offers only what the lens reports (no ISO slider on a lens that cannot lock exposure) and the applied values shown after a capture match what you set.

### FV-003 · Preview look at 30 fps (S2), about 15 min
1. Open the camera, pick `warm-film`, enable the developer frame-rate overlay (Honor: Developer options → "Profile HWUI rendering"; iPhone: none needed, watch for stutter).
2. Pan slowly for 10 minutes in daylight, then 2 minutes indoors.
3. Pass when the preview stays smooth (≥ 30 fps on the overlay, no visible stutter) and the phone is only warm, not hot.

### FV-004 · Motion clip sync with a real microphone (S3), about 10 min
1. Turn LIVE on. Hold the phone 1 m from your hands. Take 10 Motion photos, clapping once about a second after each shutter press.
2. Back up and open each clip on the web dashboard. Step frame by frame to the frame where the hands meet and listen for the clap.
3. Pass when the clap is heard within about one frame of the hands meeting in at least 9 of 10 clips. Also note the battery level before and after 10 minutes with LIVE on, and whether the phone warns about heat.
4. Listen for a skip or a doubled sound about 1.5 s into each clip (where the shutter was): an earlier build lost 50 to 100 ms of sound there (fixed, see S3).
5. Check that the sound is not constantly late. The app corrects the AAC encoder's built-in delay (about 46 ms) only when the phone uses Android's own encoder or an encoder that declares its delay; note the phone if every clap is late by the same amount.

### FV-005 · Background upload under MagicOS (S4), about 20 min
1. Turn on Wi-Fi, take 5 photos and one Motion photo, then swipe the app away from recents.
2. Leave the phone locked for 20 minutes, then open the web dashboard.
3. Pass when all 6 Memories show as backed up without reopening the app. If not, open the app and note how long they take; record the MagicOS battery setting for Doro Cam ("Manage automatically" or "Manage manually").

### FV-007 · Preview vs saved photo colour (S7), about 5 min
1. Pick `warm-film`, frame a scene with skin, sky and a white wall, take a screenshot of the preview, then take the photo.
2. Compare the screenshot with the rendered photo side by side.
3. Pass when you cannot see a colour difference between them (the emulator measured a mean ΔE2000 below 1 between paths).
