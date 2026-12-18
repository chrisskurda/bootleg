#!/usr/bin/env bash
# Release build of the bootleg desktop app for the machine this runs on, with the same steps CI runs
# (.github/workflows/build.yml): tests, native plugin tests, the Tauri build, and the self-test of the built app.
#   scripts/release-build.sh [--skip-tests] [--no-install]
#     on macOS (not in CI) the built app also replaces /Applications/bootleg.app; the old one goes to the Trash (owner, 2026-11-28)
#     macOS  → release/bootleg-<version>-macos-<arch>.zip                 (the .app, zipped)
#     Linux  → release/bootleg-<version>-linux-<arch>.deb and .AppImage
#     Windows: use scripts/release-build.ps1 (docs/RELEASING.md)
# Also writes release/release-manifest.json (schema 1: what was built, from which commit, which steps ran and how
# they ended, and a sha256 per file). Nothing is tagged, committed, or pushed.
# A build from a modified tree says so: the files are named -dirty and the manifest records it.
# Needs: node 22+, npm, Rust (cargo), ffmpeg, Google Chrome (tests); on Linux also the packages listed in
# docs/RELEASING.md (WebKitGTK, GStreamer, xvfb).
set -euo pipefail
cd "$(dirname "$0")/.."

SKIP_TESTS=0; INSTALL=1
for arg in "$@"; do
  case "$arg" in
    --skip-tests) SKIP_TESTS=1 ;;
    --no-install) INSTALL=0 ;;
    *) echo "release-build: unknown option $arg" >&2; exit 2 ;;
  esac
done

MIN_FREE_GB=8   # a release build of the Rust side from nothing writes about 6 GB into src-tauri/target
NATIVE_TEST_MANIFESTS=(src-tauri/features/cd plugins/checker/native src-tauri/features/capture plugins/acoustid/native plugins/ipod/native plugins/karma/native src-tauri/plugin-api)

OUT=release
MANIFEST="$OUT/release-manifest.json"
VERSION=$(node -p "require('./package.json').version")
COMMIT=$(git rev-parse HEAD)
IS_DIRTY=false; [ -z "$(git status --porcelain)" ] || IS_DIRTY=true
IS_TAGGED=false; [ "$(git rev-parse --verify --quiet "v$VERSION^{commit}" || true)" = "$COMMIT" ] && IS_TAGGED=true
SUFFIX=""; [ "$IS_DIRTY" = true ] && SUFFIX="-dirty"
case "$(uname -m)" in arm64|aarch64) ARCH=arm64 ;; x86_64|amd64) ARCH=x64 ;; *) ARCH=$(uname -m) ;; esac
STEPS=(); ARTIFACTS=()

sha256_of() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
join_by_comma() { local IFS=,; echo "$*"; }
# step names, statuses, and file names below are fixed words from this script, so they need no JSON escaping
record_step() { STEPS+=("{\"name\":\"$1\",\"status\":\"$2\",\"note\":\"${3:-}\"}"); }
record_artifact() { ARTIFACTS+=("{\"file\":\"$1\",\"target\":\"$2\",\"bytes\":$(wc -c < "$OUT/$1" | tr -d ' '),\"sha256\":\"$(sha256_of "$OUT/$1")\"}"); }
write_manifest() {
  cat > "$MANIFEST" <<JSON
{
  "schema": 1,
  "component": "bootleg-desktop",
  "version": "$VERSION",
  "commit": "$COMMIT",
  "dirty": $IS_DIRTY,
  "tagged": $IS_TAGGED,
  "host": "$(uname -s | tr 'A-Z' 'a-z')-$(uname -m)",
  "builtAt": "$(date -u +%FT%TZ)",
  "result": "$1",
  "steps": [$(join_by_comma ${STEPS[@]+"${STEPS[@]}"})],
  "artifacts": [$(join_by_comma ${ARTIFACTS[@]+"${ARTIFACTS[@]}"})]
}
JSON
}
run_step() {   # run_step <name> <command…>: a failing step is recorded, the manifest says "failed", and the script stops
  local name=$1; shift
  echo; echo "== $name: $*"
  if "$@"; then record_step "$name" pass; else record_step "$name" fail; write_manifest failed; echo "release-build: $name failed" >&2; exit 1; fi
}
native_tests() { local dir; for dir in "${NATIVE_TEST_MANIFESTS[@]}"; do cargo test --manifest-path "$dir/Cargo.toml" || return 1; done; }

case "$(uname -s)" in
  Darwin) TARGET="macos-$ARCH"; BUNDLES=app; BUILT_BINARY=src-tauri/target/release/bundle/macos/bootleg.app/Contents/MacOS/bootleg ;;
  Linux)  TARGET="linux-$ARCH"; BUNDLES=deb,appimage; BUILT_BINARY=src-tauri/target/release/bootleg ;;
  *) echo "release-build: this script builds on macOS and Linux; on Windows run scripts/release-build.ps1" >&2; exit 2 ;;
esac

# Only a folder this script made (it holds our manifest) or an empty one is ever cleared.
if [ -e "$OUT" ] && [ ! -f "$MANIFEST" ] && [ -n "$(ls -A "$OUT")" ]; then
  echo "release-build: $OUT/ exists and was not made by this script; move it away first" >&2; exit 2
fi
rm -rf "$OUT"; mkdir -p "$OUT"

REQUIRED_TOOLS=(node npm cargo ffmpeg git); [ "$(uname -s)" = Linux ] && REQUIRED_TOOLS+=(xvfb-run dbus-run-session)
for tool in "${REQUIRED_TOOLS[@]}"; do command -v "$tool" >/dev/null 2>&1 || { echo "release-build: $tool is not installed (docs/RELEASING.md lists what each host needs)" >&2; exit 2; }; done
FREE_GB=$(( $(df -Pk . | awk 'NR==2 {print $4}') / 1024 / 1024 ))
[ "$FREE_GB" -ge "$MIN_FREE_GB" ] || { echo "release-build: only $FREE_GB GB free here; the build needs about $MIN_FREE_GB GB" >&2; exit 2; }

run_step install npm ci --no-audit --no-fund
if [ "$SKIP_TESTS" = 1 ]; then
  record_step tests skipped "--skip-tests"; record_step native-tests skipped "--skip-tests"
else
  run_step tests npm test
  run_step native-tests native_tests
fi
run_step build npx tauri build --bundles "$BUNDLES"
run_step self-test scripts/selftest.sh "$BUILT_BINARY"

BUNDLE_DIR=src-tauri/target/release/bundle
if [ "$(uname -s)" = Darwin ]; then
  APP_ZIP="bootleg-$VERSION$SUFFIX-$TARGET.zip"
  run_step package ditto -c -k --keepParent "$BUNDLE_DIR/macos/bootleg.app" "$OUT/$APP_ZIP"
  record_artifact "$APP_ZIP" "$TARGET"
else
  # Tauri names its bundles after the version, so exactly this build's files are picked up, not an older one's
  for kind in deb AppImage; do
    dir=$BUNDLE_DIR/$(echo "$kind" | tr 'A-Z' 'a-z')
    built=$(find "$dir" -maxdepth 1 -name "bootleg_${VERSION}_*.$kind" | head -1)
    [ -n "$built" ] || { record_step package fail "no $kind for $VERSION in $dir"; write_manifest failed; echo "release-build: no $kind bundle was produced" >&2; exit 1; }
    cp "$built" "$OUT/bootleg-$VERSION$SUFFIX-$TARGET.$kind"
    record_artifact "bootleg-$VERSION$SUFFIX-$TARGET.$kind" "$TARGET"
  done
  record_step package pass
fi

write_manifest complete
# install on this Mac: the previous copy is moved to the Trash (recoverable), never deleted
if [ "$(uname -s)" = Darwin ] && [ "$INSTALL" = 1 ] && [ -z "${CI:-}" ]; then
  if [ -d /Applications/bootleg.app ]; then mv /Applications/bootleg.app "$HOME/.Trash/bootleg $(date +%Y-%m-%d\ %H.%M.%S).app"; fi
  ditto "$BUNDLE_DIR/macos/bootleg.app" /Applications/bootleg.app && echo "installed: /Applications/bootleg.app (the previous one is in the Trash; quit and reopen bootleg to use this build)"
fi
echo; echo "bootleg $VERSION ($(git rev-parse --short HEAD)$SUFFIX) for $TARGET → $OUT/"; ls -la "$OUT"
