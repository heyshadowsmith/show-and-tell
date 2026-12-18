#!/usr/bin/env bash
# Build Show & Tell.app and install it in /Applications (or the folder you pass). macOS, with Node and npm.
# The app runs the recorder from this skill's folder, so only changes to desktop/ need a new build.
set -euo pipefail
SKILL="$(cd "$(dirname "$0")/.." && pwd)"
DEST="${1:-/Applications}"
APP="$DEST/Show & Tell.app"
ID=dev.show-and-tell.app

[ "$(uname)" = "Darwin" ] || { echo "The app is for macOS." >&2; exit 1; }
command -v npm >/dev/null || { echo "npm is missing. Install Node (brew install node) and run this again." >&2; exit 1; }
if pgrep -f "$APP/Contents/MacOS/" >/dev/null; then echo "Show & Tell is open. Quit it, then run this again." >&2; exit 1; fi
if [ -e "$APP" ] && [ "$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$APP/Contents/Info.plist" 2>/dev/null)" != "$ID" ]; then
  echo "$APP is a different app. Not replacing it." >&2; exit 1
fi

cd "$SKILL/desktop"
npm ci --no-fund --no-audit
# npm ci sometimes leaves Electron without its binary (its download step didn't run): fetch it then.
[ -d node_modules/electron/dist/Electron.app/Contents/Frameworks ] || node node_modules/electron/install.js
chmod +x node_modules/node-pty/prebuilds/darwin-*/spawn-helper   # the npm package ships it without the bit

OUT="$(mktemp -d)"; trap 'rm -rf "$OUT"' EXIT
cat > "$OUT/info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>NSMicrophoneUsageDescription</key><string>Show &amp; Tell records your voice with your clips.</string>
<key>NSCameraUsageDescription</key><string>Show &amp; Tell can add your camera to your clips.</string>
<key>NSScreenCaptureUsageDescription</key><string>Show &amp; Tell records the screen or window you pick.</string>
</dict></plist>
PLIST
npx electron-packager . "Show & Tell" --platform=darwin --arch="$(uname -m | sed 's/x86_64/x64/')" --out="$OUT" --no-asar \
  --app-bundle-id="$ID" --icon="$SKILL/scripts/assets/ShowAndTell.icns" --extend-info="$OUT/info.plist" \
  --app-category-type=public.app-category.developer-tools
BUILT="$(find "$OUT" -maxdepth 2 -name 'Show & Tell.app' | head -1)"
node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ dir: process.argv[2] }))' "$BUILT/Contents/Resources/app/skill.json" "$SKILL"
# Signed ad hoc, identified by its bundle ID and not this build's hash, so macOS keeps the microphone
# permission when the app is rebuilt.
codesign --force --deep -s - "$BUILT"
codesign --force -s - -r="designated => identifier \"$ID\"" "$BUILT"
mkdir -p "$DEST"
rm -rf "$APP"
ditto "$BUILT" "$APP"
echo "Installed: $APP"
