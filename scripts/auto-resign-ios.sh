#!/usr/bin/env bash
set -euo pipefail

# Continuous local macOS IPA auto-resign & optional wireless device refresh script.
# Re-signs CineLAN.ipa with your local Apple Development certificate before the 7-day
# free Personal Team window expires, and optionally pushes it wirelessly to paired iOS devices.

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
PLIST_LABEL="com.cinelan.ios-autoresign"
PLIST_PATH="$HOME/Library/LaunchAgents/${PLIST_LABEL}.plist"
LOG_FILE="$HOME/Library/Logs/cinelan-ios-autoresign.log"

ACTION="run"
PUSH_DEVICE=false
TEAM_ID="${APPLE_TEAM_ID:-}"
BUNDLE_ID="${IOS_BUNDLE_ID:-com.cinelan.mobile}"
INTERVAL_DAYS=5

while [[ $# -gt 0 ]]; do
  case "$1" in
    --install-launchd)
      ACTION="install-launchd"
      shift
      ;;
    --uninstall-launchd)
      ACTION="uninstall-launchd"
      shift
      ;;
    --push-device)
      PUSH_DEVICE=true
      shift
      ;;
    --team-id)
      TEAM_ID="$2"
      shift 2
      ;;
    --bundle-id)
      BUNDLE_ID="$2"
      shift 2
      ;;
    --interval-days)
      INTERVAL_DAYS="$2"
      shift 2
      ;;
    -h|--help)
      cat <<EOF
Usage: $0 [options]

Options:
  --push-device          After re-signing, auto-install onto connected/Wi-Fi paired iPhones via devicectl
  --team-id TEAM_ID      Apple Team ID (auto-detected from Keychain if omitted)
  --bundle-id BUNDLE_ID  iOS Bundle Identifier (default: com.cinelan.mobile)
  --interval-days N      Renewal interval in days for launchd (default: 5)
  --install-launchd      Install macOS launchd scheduled job (runs every N days automatically)
  --uninstall-launchd    Remove macOS launchd scheduled job
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [[ "$ACTION" == "uninstall-launchd" ]]; then
  launchctl bootout "gui/$(id -u)/${PLIST_LABEL}" 2>/dev/null || true
  rm -f "$PLIST_PATH"
  echo "[CineLAN Auto-Resign] Removed launchd agent: $PLIST_PATH"
  exit 0
fi

if [[ "$ACTION" == "install-launchd" ]]; then
  INTERVAL_SEC=$((INTERVAL_DAYS * 86400))
  mkdir -p "$(dirname "$PLIST_PATH")" "$(dirname "$LOG_FILE")"
  cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${PLIST_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>${ROOT_DIR}/scripts/auto-resign-ios.sh</string>
    <string>--push-device</string>
    <string>--bundle-id</string>
    <string>${BUNDLE_ID}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>APPLE_TEAM_ID</key>
    <string>${TEAM_ID}</string>
  </dict>
  <key>StartInterval</key>
  <integer>${INTERVAL_SEC}</integer>
  <key>RunAtLoad</key>
  <false/>
  <key>StandardOutPath</key>
  <string>${LOG_FILE}</string>
  <key>StandardErrorPath</key>
  <string>${LOG_FILE}</string>
</dict>
</plist>
EOF
  launchctl bootout "gui/$(id -u)/${PLIST_LABEL}" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$PLIST_PATH"
  echo "[CineLAN Auto-Resign] Installed macOS launchd job (every ${INTERVAL_DAYS} days): $PLIST_PATH"
  echo "[CineLAN Auto-Resign] Logs: $LOG_FILE"
  exit 0
fi

echo "=== [CineLAN Auto-Resign] $(date -Iseconds) ==="
ARGS=(--mode development --bundle-id "$BUNDLE_ID")
if [[ -n "$TEAM_ID" ]]; then
  ARGS+=(--team-id "$TEAM_ID")
fi

bash "$ROOT_DIR/scripts/package-ios.sh" "${ARGS[@]}"

APP_BUNDLE="$ROOT_DIR/apps/mobile/release/ios/CineLAN.xcarchive/Products/Applications/CineLAN.app"
SIGNED_IPA="$ROOT_DIR/apps/mobile/release/ios/CineLAN-0.1.0-ios-development.ipa"

if [[ "$PUSH_DEVICE" == "true" && -d "$APP_BUNDLE" ]]; then
  echo "[CineLAN Auto-Resign] Scanning for online USB/Wi-Fi paired iOS devices..."
  DEVICES="$(xcrun devicectl list devices 2>/dev/null | awk '/connected|available/ && /iPhone|iPad/ {print $(NF-1)}' || true)"
  if [[ -z "$DEVICES" ]]; then
    echo "[CineLAN Auto-Resign] No online iOS device detected right now. Fresh signed IPA saved at: $SIGNED_IPA"
  else
    for DEV_ID in $DEVICES; do
      echo "[CineLAN Auto-Resign] Installing refreshed CineLAN onto device ${DEV_ID}..."
      xcrun devicectl device install app --device "$DEV_ID" "$APP_BUNDLE" || true
    done
  fi
fi

echo "[CineLAN Auto-Resign] Done. Signed IPA: $SIGNED_IPA"
