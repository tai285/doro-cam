# Core camera gaps (MVP)

Roadmap: [P2](../product/roadmap.md) and [P6](../product/roadmap.md). An audit of the built camera code on 2026-12-19 against the MVP requirements for manual controls (CAM-, EXP-), image profiles (PRF-) and LIVE Motion Memories (MOT-) found the gaps below. Everything else in those areas already has code and requirement-tagged tests; the phase files still describe it as `todo`, and their status is updated separately.

### CAM-T-040 LIVE sound mute per capture and the microphone-off explanation
- **Status:** in-progress (host tests pass; Android Emulator and iOS Simulator runs outstanding)
- **Platform:** any
- **Depends:** CAM-T-024, CAM-T-032
- **Requirements:** MOT-003, CAM-052
- **Docs:** [specs/camera.md](../specs/camera.md) (`CaptureRequest`), [specs/media.md](../specs/media.md), [design/camera-ux.md](../design/camera-ux.md) (LIVE), ADR-0005
- **Scope:** `CaptureRequest.muteAudio` across the Pigeon bridge; Android `ClipAssembler`/`MotionCoordinator` and iOS `CameraSession.captureMotion` leave the audio out of a muted clip while the session keeps recording sound; the session opens with audio whenever the microphone is granted; the resolver and `controlAvailability` treat a refused microphone permission like a missing microphone, with a reason that names the permission; the LIVE press-and-hold menu (`LiveSheet`) with the LIVE and Sound switches and a link to the system settings.
- **Out of scope:** muting video recordings (Post, VID-001); a first-use microphone explainer.
- **Acceptance:** muting makes the next LIVE captures request a silent clip and un-muting restores sound without reopening the session (controller test); without microphone permission LIVE is silent, says why, and the menu opens Settings (resolver, availability and widget tests); a muted clip has no audio samples (Kotlin `MotionTest`; Swift `testSelectCutsVideoAndAudioWithTheSameWindow`); on the Android Emulator a muted LIVE capture's MP4 has no audio track.
- **Tests:** `test/features/camera_controller_test.dart`, `test/features/camera_screen_test.dart`, `test/domain/intent_resolver_test.dart`, `test/domain/control_availability_test.dart`, `packages/doro_camera/test/mapping_test.dart`, `MotionTest.kt`; emulator and Simulator runs are still to do.
- **Doc updates:** specs/camera.md, design/camera-ux.md, field-verification.md (FV-017).
