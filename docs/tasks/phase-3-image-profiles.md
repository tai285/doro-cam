# Phase 3 — Image Profile Engine

Roadmap: [P3](../product/roadmap.md). Goal: original film-inspired looks in the live preview and at capture, non-destructively (ADR-0004), on Android and iOS.

This file was refined from the backlog epic on 2026-12-19, after most of the code already existed. Each task records what is built and what is still missing. Two parts of the build differ from ADR-0004 and the spec, and need an owner decision before these tasks can be `done` (see "Open contradictions" in the [roadmap](../product/roadmap.md)):

- Profiles are Dart code in `apps/mobile/lib/profiles/` and their LUTs are compiled at runtime. ADR-0004 and [image-profile.md](../specs/image-profile.md) say JSON definitions in `packages/profiles`, compiled at build time, with the LUTs committed.
- The preview uses a Flutter fragment shader (option B in [architecture/camera.md](../architecture/camera.md#preview-pipeline)), but spike S2, which was meant to choose between A and B, is only half answered: option B passes parity on the emulator, option A was not built, and the choice awaits the owner (SPK-T-002).

### PRF-T-001 Profile model and LUT compiler
- **Status:** in-progress
- **Progress:** audit 2026-12-19. Built: `profiles/image_profile.dart`, `color_math.dart`, `color_pipeline.dart` and `lut.dart` (33³ LUT, float16 `.lut` and `.cube` export), with unit and property tests in `test/profiles/color_pipeline_test.dart` and `profile_model_test.dart`. Remaining: the owner decision on Dart-at-runtime vs `packages/profiles` at build time (ADR-0004); a JSON Schema if definitions stay declarative.
- **Platform:** dart
- **Depends:** SPK-T-007
- **Requirements:** PRF-002, PRF-010
- **Docs:** [image-profile.md](../specs/image-profile.md), ADR-0004
- **Scope:** the profile definition, validation, the color pipeline and the compiler to a 33³ LUT, plus its serialized formats.
- **Out of scope:** effects, rendering, UI.
- **Acceptance:** every definition validates; compilation is deterministic; LUT output is byte-stable per profile version.
- **Tests:** unit tests for each color stage; property tests over random valid parameters (finite, in-range output); compiled-LUT golden checksums.
- **Doc updates:** image-profile.md and ADR-0004 if the location or build step changes.

### PRF-T-002 Five original profiles and effects
- **Status:** in-progress
- **Progress:** audit 2026-12-19. Built: `profiles/builtin_profiles.dart` (Natural, Warm Film, Soft Film, Instant Warm, Mono Classic) and `effects.dart` (grain, vignette), with golden LUT checksums for every shipped version (`test/profiles/lut_render_test.dart`). Remaining: owner review that the five looks and names are acceptable as original works (PRF-010).
- **Platform:** dart
- **Depends:** PRF-T-001
- **Requirements:** PRF-004, PRF-006, PRF-010
- **Docs:** [image-profile.md](../specs/image-profile.md)
- **Scope:** five original profiles; grain and vignette effects normalized to image size and seeded per Memory.
- **Out of scope:** post-MVP effects (PRF-007).
- **Acceptance:** each profile compiles and has a golden; effects are resolution-independent and deterministic for a seed.
- **Tests:** golden checksums per profile version; effect determinism and resolution-scaling tests.
- **Doc updates:** image-profile.md (profile list).

### PRF-T-003 CPU reference renderer and parity harness
- **Status:** in-progress
- **Progress:** audit 2026-12-19. Built: `profiles/renderer.dart` (reference renderer), `fixtures.dart`, and `measureParity` (ΔE2000 mean and p95) with tests comparing the LUT path and the GPU texture path against the exact path. Spike S7 (2026-12-19) compared it with ffmpeg `lut3d` well inside the thresholds, using this Dart renderer as the reference instead of a TypeScript one. Remaining: parity against the native capture renderers on the emulator and the Simulator.
- **Platform:** dart
- **Depends:** PRF-T-001, SPK-T-007
- **Requirements:** PRF-009
- **Docs:** [image-profile.md](../specs/image-profile.md) (parity), [spikes.md](../research/spikes.md) (S7)
- **Scope:** the reference renderer that defines the look, standard fixtures, and a parity measure with the spec's thresholds.
- **Out of scope:** worker re-rendering (PRF-005).
- **Acceptance:** every profile meets the spec thresholds on the standard fixtures for the preview path and both native capture paths.
- **Tests:** ΔE2000 against published reference pairs; parity tests per profile and path.
- **Doc updates:** image-profile.md if thresholds change (owner approval).

### PRF-T-004 Live preview grading
- **Status:** in-progress
- **Progress:** audit 2026-12-19. Built: `assets/shaders/profile.frag` and `profiles/shader_params.dart`, which packs a profile into the shader's uniforms; tests reproduce the shader's lookup on the CPU. `profile_shader_parity_test.dart` passes 25 of 25 cases on the emulator (2026-12-28). Remaining: the owner's S2 decision and the architecture/ADR update recording it; a run on the Simulator; real-device frame rate is FV-003.
- **Platform:** dart
- **Depends:** PRF-T-002, SPK-T-002
- **Requirements:** PRF-001, PRF-009, NFR-003
- **Docs:** [architecture/camera.md](../architecture/camera.md#preview-pipeline), [image-processing.md](../research/image-processing.md)
- **Scope:** the profile applied to the live preview texture.
- **Out of scope:** video grading (PRF-011).
- **Acceptance:** the graded preview matches the reference renderer within tolerance on the emulator and the Simulator.
- **Tests:** shader-parameter unit tests; an on-device parity test on the emulator and the Simulator.
- **Doc updates:** architecture/camera.md (preview pipeline decision); field-verification.md (FV-003).

### PRF-T-005 Android capture rendering
- **Status:** in-progress
- **Progress:** audit 2026-12-19. Built: `RenderSpec` carries the packed LUT, grain, vignette and aspect from Dart; `RenditionWriter.kt` and `ImageMath.kt` render the rendered, display and thumbnail JPEGs; the instrumented `theLookIsAppliedOnlyToTheRenditionAndTheOriginalStaysUntouched` covers non-destruction. Remaining: a pixel-parity test against the reference renderer on the emulator.
- **Platform:** android
- **Depends:** PRF-T-002
- **Requirements:** PRF-002, PRF-003, PRF-006
- **Docs:** [architecture/camera.md](../architecture/camera.md) (capture pipeline)
- **Scope:** render the profile into the rendered JPEG at capture; the original is never modified.
- **Out of scope:** re-rendering later (PRF-005).
- **Acceptance:** on the emulator the rendered file matches the reference within tolerance and the original is byte-identical to the camera output.
- **Tests:** JUnit tests for the LUT and effects math; instrumented render and parity tests.
- **Doc updates:** none expected.

### PRF-T-006 iOS capture rendering
- **Status:** in-progress
- **Progress:** audit 2026-12-19. Built: `DoroCameraCore/StillRenderer.swift` (Core Image LUT, grain, vignette, crop, downscale); `StillRendererTests` pass under `swift test` on cloud macOS (run 43584089870, FV-009). Remaining: a pixel-parity test against the reference renderer; a Simulator run that captures with a look.
- **Platform:** ios
- **Depends:** PRF-T-002
- **Requirements:** PRF-002, PRF-003, PRF-006
- **Docs:** [architecture/camera.md](../architecture/camera.md) (capture pipeline)
- **Scope:** the Swift equivalent of PRF-T-005.
- **Out of scope:** re-rendering later (PRF-005).
- **Acceptance:** XCTest parity against the reference within tolerance; the Simulator synthetic run produces a rendered file and an untouched original.
- **Tests:** XCTest for the renderer; a Simulator integration test.
- **Doc updates:** none expected.

### PRF-T-007 Profile picker
- **Status:** in-progress
- **Progress:** audit 2026-12-19. Built: the Look picker in `features/camera/presentation/camera_panels.dart` from `ProfileRegistry.latest`, with the chosen profile stored on the Memory; widget tests tagged [PRF-001] and [PRF-004] in `camera_screen_test.dart`. Remaining: nothing found beyond PRF-T-004.
- **Platform:** dart
- **Depends:** PRF-T-002, PRF-T-004
- **Requirements:** PRF-001, PRF-004
- **Docs:** [camera-ux.md](../design/camera-ux.md)
- **Scope:** choose a profile on the camera screen; the preview and the next capture use it.
- **Out of scope:** custom profiles (PRF-008).
- **Acceptance:** every shipped profile is selectable and its `id@version` is stored on the captured Memory.
- **Tests:** widget tests for the picker and the stored profile reference.
- **Doc updates:** none expected.

### PRF-T-008 Phase 3 end-to-end suite on both platforms
- **Status:** todo
- **Platform:** dart
- **Depends:** PRF-T-003, PRF-T-005, PRF-T-006, PRF-T-007
- **Requirements:** PRF-001, PRF-002, PRF-003, PRF-009
- **Docs:** [testing-strategy.md](../development/testing-strategy.md)
- **Scope:** an `integration_test` journey on the Android Emulator and the iOS Simulator: pick a profile → capture → the Memory has an untouched original and a rendered file within parity tolerance of the reference.
- **Out of scope:** video, re-rendering.
- **Acceptance:** green on the emulator (WSL) and the Simulator (`ios.yml`).
- **Tests:** this task *is* the test; its regression sensitivity is demonstrated as in CAM-T-018.
- **Doc updates:** roadmap.md (P3 status).
