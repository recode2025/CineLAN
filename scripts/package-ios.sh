#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
IOS_DIR="$ROOT_DIR/apps/mobile/ios"
OUT_DIR="$ROOT_DIR/apps/mobile/release/ios"
VERSION="0.1.0"

MODE="unsigned"
TEAM_ID="${APPLE_TEAM_ID:-}"
BUNDLE_ID="${IOS_BUNDLE_ID:-com.cinelan.mobile}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --mode)
      MODE="$2"
      shift 2
      ;;
    --team-id)
      TEAM_ID="$2"
      shift 2
      ;;
    --bundle-id)
      BUNDLE_ID="$2"
      shift 2
      ;;
    -h|--help)
      echo "Usage: $0 [--mode unsigned|development|adhoc|appstore] [--team-id TEAM_ID] [--bundle-id BUNDLE_ID]"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

mkdir -p "$OUT_DIR"

if [[ ! -d "$IOS_DIR/CineLAN.xcworkspace" ]]; then
  echo "[CineLAN iOS] Running pod install..."
  (cd "$IOS_DIR" && pod install)
fi

ARCHIVE_PATH="$OUT_DIR/CineLAN.xcarchive"
rm -rf "$ARCHIVE_PATH"

if [[ "$MODE" == "unsigned" ]]; then
  echo "[CineLAN iOS] Archiving Release build (unsigned for AltStore/SideStore/Sideloadly/re-signing)..."
  (
    cd "$IOS_DIR"
    xcodebuild \
      -workspace CineLAN.xcworkspace \
      -scheme CineLAN \
      -configuration Release \
      -sdk iphoneos \
      -destination 'generic/platform=iOS' \
      -archivePath "$ARCHIVE_PATH" \
      PRODUCT_BUNDLE_IDENTIFIER="$BUNDLE_ID" \
      CODE_SIGNING_ALLOWED=NO \
      CODE_SIGNING_REQUIRED=NO \
      CODE_SIGN_IDENTITY="" \
      archive
  )

  APP_PATH="$ARCHIVE_PATH/Products/Applications/CineLAN.app"
  IPA_PATH="$OUT_DIR/CineLAN-${VERSION}-ios-unsigned.ipa"
  TMP_DIR="$(mktemp -d)"
  trap 'rm -rf "$TMP_DIR"' EXIT
  mkdir -p "$TMP_DIR/Payload"
  cp -R "$APP_PATH" "$TMP_DIR/Payload/"
  rm -f "$IPA_PATH"
  (cd "$TMP_DIR" && zip -qry "$IPA_PATH" Payload)

  echo "[CineLAN iOS] Unsigned IPA ready: $IPA_PATH"
  exit 0
fi

EXPORT_PLIST="$IOS_DIR/ExportOptions.${MODE}.plist"
if [[ ! -f "$EXPORT_PLIST" ]]; then
  echo "Missing export options plist: $EXPORT_PLIST" >&2
  exit 1
fi

if [[ -z "$TEAM_ID" ]]; then
  TEAM_ID="$(security find-certificate -c "Apple Development" -p 2>/dev/null | openssl x509 -noout -subject 2>/dev/null | sed -n 's/.*OU=\([A-Z0-9]*\).*/\1/p' | head -n 1 || true)"
fi
if [[ -z "$TEAM_ID" ]]; then
  echo "ERROR: Missing Apple Team ID. Pass --team-id <TEAM_ID> or set APPLE_TEAM_ID." >&2
  exit 1
fi

TMP_PLIST="$(mktemp /tmp/cinelan-export-XXXXXX.plist)"
trap 'rm -f "$TMP_PLIST"' EXIT
sed "s|<string>YOUR_TEAM_ID</string>|<string>${TEAM_ID}</string>|g" "$EXPORT_PLIST" > "$TMP_PLIST"

echo "[CineLAN iOS] Archiving signed Release build (mode=${MODE}, team=${TEAM_ID}, bundleId=${BUNDLE_ID})..."
(
  cd "$IOS_DIR"
  xcodebuild \
    -workspace CineLAN.xcworkspace \
    -scheme CineLAN \
    -configuration Release \
    -sdk iphoneos \
    -destination 'generic/platform=iOS' \
    -archivePath "$ARCHIVE_PATH" \
    DEVELOPMENT_TEAM="$TEAM_ID" \
    PRODUCT_BUNDLE_IDENTIFIER="$BUNDLE_ID" \
    CODE_SIGN_STYLE=Automatic \
    -allowProvisioningUpdates \
    archive
)

EXPORT_DIR="$OUT_DIR/export-${MODE}"
rm -rf "$EXPORT_DIR"
echo "[CineLAN iOS] Exporting signed IPA..."
(
  cd "$IOS_DIR"
  xcodebuild \
    -exportArchive \
    -archivePath "$ARCHIVE_PATH" \
    -exportPath "$EXPORT_DIR" \
    -exportOptionsPlist "$TMP_PLIST" \
    -allowProvisioningUpdates
)

if [[ -f "$EXPORT_DIR/CineLAN.ipa" ]]; then
  FINAL_IPA="$OUT_DIR/CineLAN-${VERSION}-ios-${MODE}.ipa"
  cp "$EXPORT_DIR/CineLAN.ipa" "$FINAL_IPA"
  echo "[CineLAN iOS] Signed IPA ready: $FINAL_IPA"
fi
