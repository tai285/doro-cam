#!/usr/bin/env bash
# Packs a release iPhone .app into an unsigned .ipa that a sideloading tool signs with a free Apple Account.
#
#   scripts/ios-package-ipa.sh apps/mobile/build/ios/iphoneos/Runner.app out/doro-cam.ipa
#
# Refuses builds that cannot work on the owner's phone: debug builds (they do not open from the home
# screen), builds holding the synthetic camera (ADR-0013), and bundles without an executable or Info.plist.
# Exit codes: 0 packed, 1 the bundle must not be shipped, 2 usage error or missing bundle.
set -euo pipefail

if [ $# -ne 2 ] || [[ "$2" != *.ipa ]]; then
  echo "usage: $0 <Runner.app> <output.ipa>" >&2
  exit 2
fi
APP="${1%/}"
OUT="$2"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [ ! -d "$APP" ]; then
  echo "error: app bundle not found: $APP" >&2
  exit 2
fi
NAME="$(basename "$APP" .app)"
for required in Info.plist "$NAME" Frameworks/App.framework/App; do
  if [ ! -f "$APP/$required" ]; then
    echo "error: $APP has no $required" >&2
    exit 1
  fi
done
# Only debug builds carry the Dart kernel snapshot; release builds are compiled ahead of time.
if [ -e "$APP/Frameworks/App.framework/flutter_assets/kernel_blob.bin" ]; then
  echo "error: $APP is a debug build; build it with 'flutter build ios --release --no-codesign'" >&2
  exit 1
fi
bash "$HERE/check-synthetic-camera.sh" --expect-absent "$APP"

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/Payload" "$(dirname "$OUT")"
cp -R "$APP" "$STAGE/Payload/"
OUT="$(cd "$(dirname "$OUT")" && pwd)/$(basename "$OUT")"
rm -f "$OUT"
(cd "$STAGE" && zip -qry "$OUT" Payload)
echo "Packed $OUT"
