#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TAURI_DIR="$ROOT_DIR/apps/desktop-tauri"
TAURI_CONF="$TAURI_DIR/src-tauri/tauri.conf.json"
APP_BUNDLE="$TAURI_DIR/src-tauri/target/release/bundle/macos/StarVessel.app"
SV_BIN="$ROOT_DIR/target/release/sv"

IDENTITY="${SV_MACOS_SIGN_IDENTITY:-}"
AD_HOC=false
SKIP_BUILD=false
NOTARIZE=false
KEYCHAIN_SMOKE=false
OUT_DIR="$ROOT_DIR/dist/macos"

usage() {
  cat <<'EOF'
Usage: scripts/package-macos.sh [options]

Builds release UI + `sv` daemon + StarVessel.app bundle, embeds `sv` inside
StarVessel.app/Contents/MacOS/, signs with Apple Developer ID Hardened Runtime,
verifies strictly (`codesign --verify --deep --strict`), creates a signed DMG,
and optionally submits to Apple notarization (`notarytool`).

Options:
  --identity <name|sha1>  Developer ID Application signing identity
                          (default: $SV_MACOS_SIGN_IDENTITY or auto-discovered)
  --ad-hoc                Ad-hoc local sign (`-`, no Hardened Runtime / notarization)
  --skip-build            Reuse existing release UI, `sv`, and `StarVessel.app`
  --keychain-smoke        Test the signed sv with a temporary credential
  --notarize              Submit DMG via `xcrun notarytool submit --wait` and staple
                          (requires $SV_NOTARY_PROFILE or $APPLE_ID + $APPLE_TEAM_ID
                          + $APPLE_APP_SPECIFIC_PASSWORD)
  --out-dir <dir>         Output directory for DMG + checksum (default: dist/macos)
  -h, --help              Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --identity)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "ERROR: --identity requires a non-empty value." >&2
        exit 1
      fi
      IDENTITY="$2"
      shift 2
      ;;
    --ad-hoc)
      AD_HOC=true
      shift
      ;;
    --skip-build)
      SKIP_BUILD=true
      shift
      ;;
    --keychain-smoke)
      KEYCHAIN_SMOKE=true
      shift
      ;;
    --notarize)
      NOTARIZE=true
      shift
      ;;
    --out-dir)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "ERROR: --out-dir requires a non-empty directory path." >&2
        exit 1
      fi
      OUT_DIR="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "ERROR: Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "ERROR: scripts/package-macos.sh must run on macOS." >&2
  exit 1
fi

if [[ "$AD_HOC" == "true" ]]; then
  if [[ "$NOTARIZE" == "true" ]]; then
    echo "ERROR: --notarize requires a real Developer ID Application identity (cannot use --ad-hoc)." >&2
    exit 1
  fi
  IDENTITY="-"
elif [[ -z "$IDENTITY" ]]; then
  IDENTITY="$(security find-identity -v -p codesigning | sed -n 's/^[[:space:]]*[0-9]*)[[:space:]]*[A-F0-9]\{40\}[[:space:]]*"\(Developer ID Application:[^"]*\)"/\1/p' | head -n 1 || true)"
  if [[ -z "$IDENTITY" ]]; then
    echo "ERROR: No 'Developer ID Application' identity found in Keychain. Pass --identity <id>, set SV_MACOS_SIGN_IDENTITY, or pass --ad-hoc." >&2
    exit 1
  fi
fi

VERSION="$(node -e "const fs = require('fs'); console.log(JSON.parse(fs.readFileSync(process.argv[1], 'utf8')).version);" "$TAURI_CONF")"
ARCH="$(uname -m)"
mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"
DMG_NAME="StarVessel-${VERSION}-macos-${ARCH}.dmg"
DMG_PATH="$OUT_DIR/$DMG_NAME"
SHA_PATH="$OUT_DIR/${DMG_NAME}.sha256"

echo "=== StarVessel v2 macOS Release Packaging ==="
echo "Version:  $VERSION ($ARCH)"
echo "Identity: $IDENTITY"
echo "Output:   $DMG_PATH"

if [[ "$SKIP_BUILD" != "true" ]]; then
  echo "[1/6] Building production UI bundle..."
  pnpm --dir "$ROOT_DIR" run build:ui

  # Prevent macOS newer ld/strip from stripping proc-macro metadata sections during release builds
  # while keeping final release binaries (`sv`, `starvessel-desktop`) stripped and compact.
  export CARGO_PROFILE_RELEASE_BUILD_OVERRIDE_STRIP="${CARGO_PROFILE_RELEASE_BUILD_OVERRIDE_STRIP:-none}"

  echo "[2/6] Building release sv daemon..."
  cargo build --manifest-path "$ROOT_DIR/Cargo.toml" --release -p sv-daemon --bin sv

  echo "[3/6] Building StarVessel.app via Tauri v2..."
  pnpm --dir "$ROOT_DIR" --filter @starvessel/desktop-tauri exec tauri build --bundles app
else
  echo "[1-3/6] Skipping builds (--skip-build); validating existing release outputs..."
fi

if [[ ! -x "$SV_BIN" ]]; then
  echo "ERROR: Release sv binary missing at $SV_BIN" >&2
  exit 1
fi
if [[ ! -d "$APP_BUNDLE" ]]; then
  echo "ERROR: StarVessel.app bundle missing at $APP_BUNDLE" >&2
  exit 1
fi

echo "[4/6] Embedding sibling sv daemon into StarVessel.app/Contents/MacOS/sv..."
install -m 0755 "$SV_BIN" "$APP_BUNDLE/Contents/MacOS/sv"

echo "[5/6] Signing sv + StarVessel.app (inside-out) and verifying strictly..."
SIGN_FLAGS=(--force --sign "$IDENTITY")
if [[ "$AD_HOC" != "true" ]]; then
  SIGN_FLAGS+=(--options runtime --timestamp)
fi

codesign "${SIGN_FLAGS[@]}" "$APP_BUNDLE/Contents/MacOS/sv"
codesign "${SIGN_FLAGS[@]}" "$APP_BUNDLE"
codesign --verify --deep --strict --verbose=2 "$APP_BUNDLE"

echo "Verifying bundled sv daemon --stdio hello handshake..."
SMOKE_DIR="$(mktemp -d /tmp/sv-pkg-smoke.XXXXXX)"
STAGE_DIR="$(mktemp -d)"
cleanup() { rm -rf "$SMOKE_DIR" "$STAGE_DIR"; }
trap cleanup EXIT

HELLO_REPLY="$(printf '{"id":0,"command":{"kind":"hello","proto_version":1,"build_id":"%s"}}\n' "$VERSION" | "$APP_BUNDLE/Contents/MacOS/sv" daemon --stdio --home "$SMOKE_DIR" --idle-secs 0)"
if ! printf '%s' "$HELLO_REPLY" | grep -q '"ok":true'; then
  echo "ERROR: Bundled sv --stdio hello check failed: $HELLO_REPLY" >&2
  exit 1
fi

if [[ "$KEYCHAIN_SMOKE" == "true" ]]; then
  echo "Running real macOS Keychain ACL smoke test..."
  SV_DAEMON_BIN="$APP_BUNDLE/Contents/MacOS/sv" \
    cargo test --locked --manifest-path "$TAURI_DIR/src-tauri/Cargo.toml" \
      --test real_daemon real_keychain_over_stdio_e2e -- --ignored --exact
fi

echo "[6/6] Packaging DMG..."
ditto "$APP_BUNDLE" "$STAGE_DIR/StarVessel.app"
ln -s /Applications "$STAGE_DIR/Applications"

rm -f "$DMG_PATH" "$SHA_PATH"
hdiutil create \
  -volname "StarVessel ${VERSION}" \
  -srcfolder "$STAGE_DIR" \
  -ov \
  -format UDZO \
  "$DMG_PATH"

if [[ "$AD_HOC" != "true" ]]; then
  codesign --force --sign "$IDENTITY" --timestamp "$DMG_PATH"
  codesign --verify --verbose=2 "$DMG_PATH"
fi

if [[ "$NOTARIZE" == "true" ]]; then
  echo "Submitting DMG to Apple notarization service (notarytool)..."
  if [[ -n "${SV_NOTARY_PROFILE:-}" ]]; then
    xcrun notarytool submit "$DMG_PATH" --keychain-profile "$SV_NOTARY_PROFILE" --wait
  elif [[ -n "${APPLE_ID:-}" && -n "${APPLE_TEAM_ID:-}" && -n "${APPLE_APP_SPECIFIC_PASSWORD:-}" ]]; then
    xcrun notarytool submit "$DMG_PATH" \
      --apple-id "$APPLE_ID" \
      --team-id "$APPLE_TEAM_ID" \
      --password "$APPLE_APP_SPECIFIC_PASSWORD" \
      --wait
  else
    echo "ERROR: --notarize requires SV_NOTARY_PROFILE or APPLE_ID + APPLE_TEAM_ID + APPLE_APP_SPECIFIC_PASSWORD." >&2
    exit 1
  fi
  xcrun stapler staple "$DMG_PATH"
  xcrun stapler validate "$DMG_PATH"
fi

(cd "$OUT_DIR" && shasum -a 256 "$DMG_NAME" > "${DMG_NAME}.sha256")

APP_SIZE="$(du -sh "$APP_BUNDLE" | awk '{print $1}')"
DMG_SIZE="$(du -sh "$DMG_PATH" | awk '{print $1}')"
echo "=== macOS Packaging Complete ==="
echo "App bundle: $APP_BUNDLE ($APP_SIZE)"
echo "DMG image:  $DMG_PATH ($DMG_SIZE)"
echo "SHA-256:    $SHA_PATH"
