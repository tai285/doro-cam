# Core camera gaps (MVP)

Roadmap: [P2](../product/roadmap.md) and [P6](../product/roadmap.md). An audit of the built camera code on 2026-12-19 against the MVP requirements for manual controls (CAM-, EXP-), image profiles (PRF-) and LIVE Motion Memories (MOT-) found the gaps below. Everything else in those areas already has code and requirement-tagged tests; the phase files list what is still missing for each task.

### CAM-T-040 LIVE sound mute per capture and the microphone-off explanation
- **Status:** in-progress (built; Android Emulator run passed 2026-12-28, including the silent-clip test, and the iOS cloud run 50481920337 passed 2026-12-19; `done` waits for its dependencies)
- **Platform:** any
- **Depends:** CAM-T-024, CAM-T-032
- **Requirements:** MOT-003, CAM-052
- **Docs:** [specs/camera.md](../specs/camera.md) (`CaptureRequest`), [specs/media.md](../specs/media.md), [design/camera-ux.md](../design/camera-ux.md) (LIVE), ADR-0005
- **Scope:** `CaptureRequest.muteAudio` across the Pigeon bridge; Android `ClipAssembler`/`MotionCoordinator` and iOS `CameraSession.captureMotion` leave the audio out of a muted clip while the session keeps recording sound; the session opens with audio whenever the microphone is granted; the resolver and `controlAvailability` treat a refused microphone permission like a missing microphone, with a reason that names the permission; the LIVE press-and-hold menu (`LiveSheet`) with the LIVE and Sound switches and a link to the system settings.
- **Out of scope:** muting video recordings (Post, VID-001); a first-use microphone explainer.
- **Acceptance:** muting makes the next LIVE captures request a silent clip and un-muting restores sound without reopening the session (controller test); without microphone permission LIVE is silent, says why, and the menu opens Settings (resolver, availability and widget tests); a muted clip has no audio samples (Kotlin `MotionTest`; Swift `testSelectCutsVideoAndAudioWithTheSameWindow`); on the Android Emulator a muted LIVE capture's MP4 has no audio track.
- **Tests:** `test/features/camera_controller_test.dart`, `test/features/camera_screen_test.dart`, `test/domain/intent_resolver_test.dart`, `test/domain/control_availability_test.dart`, `packages/doro_camera/test/mapping_test.dart`, `MotionTest.kt`, and on the emulator `mutedCaptureIsSilentAndTheNextOneHasSoundAgain`.
- **Doc updates:** specs/camera.md, design/camera-ux.md, field-verification.md (FV-017).

### CAM-T-041 Aperture control on cameras that report several apertures
- **Status:** in-progress (built; Kotlin unit tests and the Android Emulator suite passed 2026-12-28; the emulator lens has one aperture, so a real change of aperture is FV-018; `done` waits for its dependency)
- **Platform:** any
- **Depends:** CAM-T-020
- **Requirements:** CAM-013, CAM-005, CAM-050
- **Docs:** [specs/camera.md](../specs/camera.md) (resolver rule 5), [design/camera-ux.md](../design/camera-ux.md) (communicating unsupported capabilities), ADR-0002, ADR-0003
- **Scope:** `CaptureIntent.aperture` and `ResolvedCaptureSettings.aperture` (JSON, merge, presets); the resolver snaps a request to the nearest reported f-number and refuses it on fixed or unreported apertures with a reason; `ResolvedCaptureSettingsMessage.aperture` across the Pigeon bridge; Android `SettingsMapper.apertureFor` and `RequestApplier` set `LENS_APERTURE` only on lenses that report several values, and `AppliedExtractor` reports an aperture mismatch; an Aperture chip and sheet listing exactly the reported f-numbers. The fixed-aperture readout is unchanged.
- **Out of scope:** iOS (the platform reports one read-only aperture); simulated aperture or depth-of-field effects (forbidden by CAM-005).
- **Acceptance:** with two or more reported apertures the UI offers exactly those values and the chosen one reaches the plugin; with one the readout stays and no control appears; the resolver never produces an aperture the lens did not report (property test); the Android mapper never sends `LENS_APERTURE` to a fixed lens.
- **Tests:** `test/domain/intent_resolver_test.dart` (aperture group and the random property), `test/domain/control_availability_test.dart`, `test/domain/experience_test.dart`, `test/features/camera_screen_test.dart`, `packages/doro_camera/test/mapping_test.dart`, `SettingsMapperTest.kt`, `AppliedExtractorTest.kt`.
- **Doc updates:** specs/camera.md, field-verification.md (FV-018).
