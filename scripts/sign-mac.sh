#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DESKTOP_DIR="$ROOT_DIR/apps/desktop"
APP_PATH="$DESKTOP_DIR/release/mac-arm64/CineLAN Director.app"
ENTITLEMENTS="$DESKTOP_DIR/build/entitlements.mac.plist"

MODE="release"
SIGN_IDENTITY=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --mode)
      MODE="$2"
      shift 2
      ;;
    --identity)
      SIGN_IDENTITY="$2"
      shift 2
      ;;
    -h|--help)
      echo "Usage: $0 [--mode release|local-dev|adhoc] [--identity 'Developer ID Application: ...']"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

case "$MODE" in
  release)
    echo "[CineLAN macOS] Checking Developer ID Application certificate in Keychain..."
    if ! security find-identity -v -p codesigning | grep -q "Developer ID Application"; then
      echo "ERROR: No 'Developer ID Application' certificate found in Keychain." >&2
      echo "See docs/APPLE_SIGNING_GUIDE.md for obtaining a Developer ID certificate ($99/yr Apple Developer Program)." >&2
      exit 1
    fi
    echo "[CineLAN macOS] Building signed & notarized macOS DMG/ZIP..."
    (cd "$ROOT_DIR" && pnpm build && pnpm --filter @cinelan/desktop package:mac:signed)
    echo "[CineLAN macOS] Verifying signature..."
    codesign --verify --deep --strict --verbose=2 "$APP_PATH"
    spctl -a -vvv -t exec "$APP_PATH" || true
    ;;
  local-dev)
    if [[ ! -d "$APP_PATH" ]]; then
      (cd "$ROOT_DIR" && pnpm package:mac)
    fi
    if [[ -z "$SIGN_IDENTITY" ]]; then
      SIGN_IDENTITY="$(security find-identity -v -p codesigning | awk -F'"' '/Apple Development:/ {print $2; exit}')"
    fi
    if [[ -z "$SIGN_IDENTITY" ]]; then
      echo "ERROR: No 'Apple Development' certificate found. Falling back to --mode adhoc." >&2
      exit 1
    fi
    echo "[CineLAN macOS] Signing local app with '$SIGN_IDENTITY'..."
    codesign --force --deep --options runtime --entitlements "$ENTITLEMENTS" --sign "$SIGN_IDENTITY" "$APP_PATH"
    xattr -cr "$APP_PATH"
    codesign --verify --deep --strict --verbose=2 "$APP_PATH"
    echo "[CineLAN macOS] Local dev signing complete: $APP_PATH"
    ;;
  adhoc)
    if [[ ! -d "$APP_PATH" ]]; then
      (cd "$ROOT_DIR" && pnpm package:mac)
    fi
    echo "[CineLAN macOS] Ad-hoc signing local app..."
    codesign --force --deep --entitlements "$ENTITLEMENTS" --sign - "$APP_PATH"
    xattr -cr "$APP_PATH"
    codesign --verify --deep --strict --verbose=2 "$APP_PATH"
    echo "[CineLAN macOS] Ad-hoc signing complete: $APP_PATH"
    ;;
  *)
    echo "Unknown mode: $MODE (expected release|local-dev|adhoc)" >&2
    exit 1
    ;;
esac
