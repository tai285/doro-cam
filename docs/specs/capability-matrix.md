# Capability Matrix

Status: Living · Last updated: 2026-12-19 · Related: CAM-004, CAM-005, ADR-0002, ADR-0013, [camera-apis.md](../research/camera-apis.md), [testing-infrastructure.md](../research/testing-infrastructure.md), [spikes.md](../research/spikes.md), [field-verification.md](../development/field-verification.md)

This matrix makes platform limits explicit. The columns fall into three kinds:
- **API-level:** what the platform API can expose on *some* devices (from documentation research).
- **Test targets:** what the Android Emulator AVD `doro_api35` and the iOS Simulator actually report. Filled in by spikes and test runs. These are the targets agents verify against (ADR-0013, ADR-0016).
- **Field:** what the owner's real devices report. Filled in by field verification when available.

Legend: ✓ available · ◐ device-dependent / partial · ✗ not available · ? not yet verified · — not applicable · S synthetic source only (debug and test builds)

The app never reads this table at runtime. It probes capabilities (ADR-0002). This table is for planning and for spotting quirks.

## Photo controls

| Capability | Android API-level | iOS API-level | Android Emulator (API 35) | iOS Simulator | Honor X9c (field) | iPhone 12 Pro Max (field) | Notes |
|---|---|---|---|---|---|---|---|
| Any camera | ✓ | ✓ | ✓ emulated HAL (back virtual scene, front emulated) | ✗ no capture devices → S | ✓ | ✓ | Simulator uses `SyntheticCameraSource` |
| Manual ISO | ◐ needs `MANUAL_SENSOR` | ✓ custom exposure | ✓ back 100–1600, front 100–1000 (S1) | S (and fakes in XCTest) | ? FV-001 | ? FV-002 | Many mid-range Android devices report LIMITED |
| Manual shutter | ◐ needs `MANUAL_SENSOR` | ✓ | ✓ back 1 µs–0.3 s, front 13.6 µs–10.3 s (S1) | S | ? | ? | iOS max duration depends on the active format |
| Exposure compensation | ✓ | ✓ | ✓ back ±3 in 1/3 steps, front ±4 in 1/6 steps (S1) | S | ? | ? | |
| Aperture control | ◐ extremely rare (variable-aperture devices only) | ✗ read-only `lensAperture` | fixed: f/2.8 back, f/1.73 front, f/2.4 front physical `5` (S1) | S (fixed) | ? (expected fixed) | fixed per lens | **Display only** on almost all phones |
| Autofocus / tap-to-focus | ✓ | ✓ | ✓ AF modes off/auto/macro/continuous video/continuous picture (S1) | S | ? | ? | |
| Manual focus | ◐ `MINIMUM_FOCUS_DISTANCE > 0` | ✓ `lensPosition` 0–1 | ✓ to 20 D back, ~10 D front; calibration APPROXIMATE (S1) | S | ? | ? | Distance labels only if calibration is `CALIBRATED`/`APPROXIMATE` |
| WB presets | ✓ | ◐ via gains | ✓ incandescent, fluorescent, daylight, shade on the back camera (S1) | S | ? | ? | iOS presets are implemented as Kelvin → gains |
| WB Kelvin | ◐ needs `MANUAL_POST_PROCESSING` | ✓ temperature/tint → gains | ✓ `MANUAL_POST_PROCESSING` on both cameras (S1) | S | ? | ? | |
| Physical lens selection | ◐ physical IDs of logical multi-camera; OEMs may hide | ✓ discrete physical devices | ✓ front camera `1` is logical with physical `4` and `5` (S1) | S (one synthetic lens, optional second) | ? | ✓ (0.5×, 1×, 2.5×) expected | |
| Focal length reporting | ✓ | ✓ | ✓ 3.3 mm back, 4.38 / 5.84 mm front physical (S1) | S | ? | ? | 35 mm-eq computed from sensor size |
| Flash / torch | ✓ | ✓ | ✓ reported on every camera (S1) | ✗ | ? | ? | |
| RAW (DNG) | ◐ needs `RAW` capability | ✓ Bayer RAW; ProRAW on Pro models | ✓ `RAW` capability on cameras `0` and `1` (S1) | ✗ | ? | ✓ ProRAW expected | RAW is Post (CAM-047) |
| HEIF output | ◐ | ✓ | ? | S | ? | ✓ | JPEG is the universal fallback |
| HDR / enhancement | ◐ CameraX Extensions (OEM) | ◐ automatic | ✗ expected | ✗ | ? | ? | Post (CAM-045) |
| Hardware level | LEGACY / LIMITED / FULL / LEVEL_3 | — | back `0` LEVEL_3, front `1` FULL (S1) | — | ? | — | |

## Video and motion

| Capability | Android API-level | iOS API-level | Android Emulator | iOS Simulator | Honor X9c | iPhone 12 Pro Max | Notes |
|---|---|---|---|---|---|---|---|
| Video resolutions / fps | ✓ per device | ✓ per format | ? | S | ? | 4K60 expected | P8 |
| Stabilization | ◐ | ✓ | ◐ video and preview stabilization on the back camera; OIS reported on physical `4`/`5` (S1) | ✗ | ? | ? | |
| Native Live Photo capture | ✗ (no public API) | ✓ | — | ✗ | — | ? | Both platforms use the ring-buffer design; native Live Photo is optional (FV-004) |
| Audio input | ✓ | ✓ | ◐ host mic locally, silent in CI → synthetic tone in tests | ◐ synthetic tone in tests | ? | ? | |
| H.264 / HEVC encode | ✓ / ◐ | ✓ | ? (software codecs) | ? | ? | ✓ | |

## System

| Capability | Android | iOS | Emulator/Simulator | Notes |
|---|---|---|---|---|
| Background uploads after app kill | ✓ WorkManager / UIDT (OEM battery managers may delay) | ✓ background URLSession | ✓ emulator · ◐ Simulator (background sessions are limited) | S4; OEM behavior FV-005 |
| Background processing (rendering) | ◐ WorkManager | ◐ BGProcessingTask | ✓ / ◐ | Rendering happens in the foreground at capture |
| Secure token storage | ✓ Keystore | ✓ Keychain | ✓ | |

## Quirks log

| Date | Device | Quirk | Handling |
|---|---|---|---|
| 2026-11-14 | iOS (design) | The iOS plugin offers manual focus only when `isLockingFocusWithCustomLensPositionSupported` **and** `minimumFocusDistance` is known (it is -1 when unknown); the range is diopters and is always `uncalibrated` | Capability probe; the app hides the control otherwise |
| 2026-11-14 | iOS (design) | Photo stabilization cannot be controlled on iOS; the system decides | `stabilization.photo` is empty |
| 2026-11-14 | iOS (design) | The Live pre-roll copies frames to a private pool because the camera's own buffer pool is tiny (holding its buffers makes it drop frames) | 15 fps, 960 px long edge, about 2 s; clips are lower resolution than stills (FV-012) |
| 2026-11-14 | iOS (design) | `AVCapturePhotoOutput` exposes RAW only with a processed companion for rendering | DNG capture requests `rawPixelFormatType` plus a JPEG |
| 2026-12-19 | Android Emulator API 35 | The emulated HAL applies every manual value exactly as requested (0% error over 120 S1 measurements), so emulator runs prove our request and readback code, not sensor behaviour | Real tracking is FV-001 / FV-002 |
| 2026-12-19 | Android Emulator API 35 | The first `applySettings` after a session opens can return the previous EV; the capture result right after it carries the requested value | Treat the capture result as authoritative; follow-up task |
