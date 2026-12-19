#!/usr/bin/env bash
# Runs the spike measurements (SpikeMeasurementsInstrumentedTest) on the Android emulator and pulls the evidence.
# Run inside WSL from anywhere:  bash spikes/android-run.sh [output-dir] [extra gradle args...]
# On a real phone (field verification), connect it, stop the emulator and set SPIKE_ON_DEVICE=1; to run only the
# S1 measurements, set SPIKE_CLASS to "<class>#s1DumpsAllCameraCharacteristics,<class>#s1SweepsManualControlsAndRecordsAppliedValues".
# Compiles before booting the emulator so Gradle and the emulator are not competing for memory.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$(mkdir -p "${1:-$ROOT/spikes/out/android}" && cd "${1:-$ROOT/spikes/out/android}" && pwd)"
shift || true
CLASS="${SPIKE_CLASS:-com.dorocam.doro_camera.SpikeMeasurementsInstrumentedTest}"
TEST_PACKAGE="com.dorocam.doro_camera.test"
# shellcheck disable=SC1091
source "$ROOT/scripts/dev-env.sh" >/dev/null
cd "$ROOT/apps/mobile"
[ -f .dart_tool/package_config.json ] || flutter pub get >/dev/null
cd android
./gradlew -q :doro_camera:assembleDebugAndroidTest
./gradlew -q --stop
[ "${SPIKE_ON_DEVICE:-0}" = 1 ] || bash "$ROOT/scripts/emulator-start.sh" >/dev/null
set +e
./gradlew :doro_camera:connectedDebugAndroidTest \
  "-Pandroid.testInstrumentationRunnerArguments.class=$CLASS" \
  -Pandroid.testInstrumentationRunnerArguments.dorocam.spike=true "$@"
rc=$?
set -e
adb pull "/sdcard/Android/data/$TEST_PACKAGE/files/spikes/." "$OUT" >/dev/null 2>&1 || echo "nothing to pull (did the tests write evidence?)" >&2
for build in "$ROOT/apps/mobile/build/doro_camera" "$ROOT/packages/doro_camera/android/build"; do
  [ -d "$build/reports/androidTests/connected" ] && cp -r "$build/reports/androidTests/connected" "$OUT/gradle-report"
done
echo "evidence in $OUT (gradle exit $rc)"
exit $rc
