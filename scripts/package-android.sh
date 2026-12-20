#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ANDROID_DIR="$ROOT_DIR/apps/mobile/android"
OUT_DIR="$ROOT_DIR/apps/mobile/release/android"
VERSION="0.1.0"
FORMAT="apk"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --aab)
      FORMAT="aab"
      shift
      ;;
    --apk)
      FORMAT="apk"
      shift
      ;;
    -h|--help)
      echo "Usage: $0 [--apk|--aab]"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [[ -z "${ANDROID_HOME:-}" ]]; then
  if [[ -d "$HOME/Library/Android/sdk/platforms" ]]; then
    export ANDROID_HOME="$HOME/Library/Android/sdk"
  elif [[ -d "/opt/homebrew/share/android-commandlinetools/platforms" ]]; then
    export ANDROID_HOME="/opt/homebrew/share/android-commandlinetools"
  fi
fi

if [[ -z "${ANDROID_HOME:-}" ]]; then
  echo "[CineLAN Android] ANDROID_HOME not found. Install Android SDK first." >&2
  exit 1
fi
export ANDROID_SDK_ROOT="$ANDROID_HOME"

mkdir -p "$OUT_DIR"

if [[ "$FORMAT" == "aab" ]]; then
  echo "[CineLAN Android] Building Release AAB..."
  (cd "$ANDROID_DIR" && ./gradlew bundleRelease --no-daemon)
  SRC="$ANDROID_DIR/app/build/outputs/bundle/release/app-release.aab"
  DST="$OUT_DIR/CineLAN-${VERSION}-android-release.aab"
else
  echo "[CineLAN Android] Building Release APK..."
  (cd "$ANDROID_DIR" && ./gradlew assembleRelease --no-daemon)
  SRC="$ANDROID_DIR/app/build/outputs/apk/release/app-release.apk"
  DST="$OUT_DIR/CineLAN-${VERSION}-android-release.apk"
fi

cp "$SRC" "$DST"
echo "[CineLAN Android] Artifact ready: $DST"
