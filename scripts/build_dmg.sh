#!/usr/bin/env bash
# Build Show & Tell as one download: dist/Show-and-Tell-<arch>.dmg, holding Show & Tell.app with everything it
# runs inside it. People who install it need no Homebrew, Node, Python, Xcode or skill folder: they drag the app
# to Applications, and its first launch downloads the speech and voice models (~270 MB).
#
#   bash scripts/build_dmg.sh            # for this Mac's chip (x86_64 on Intel, arm64 on Apple Silicon)
#
# Build each chip's DMG on a Mac with that chip (or a CI runner of each kind): the Python packages and native
# tools are per chip. Building needs Node and npm, Xcode's command line tools (swiftc), and the internet.
#
# Inside the app, Contents/Resources/runtime/ holds:
#   SKILL.md, scripts/, references/, agents/, recorder/   the skill's files, with paths rewritten for the app
#   .claude-plugin/, skills/show-and-tell/                  so Claude loads it with --plugin-dir, not ~/.claude
#   python/                                                 a standalone Python 3.12 with faster-whisper, Kokoro…
#   bin/                                                    ffmpeg, ffprobe, whisper-server, overlay, camera, screen
# At launch the app links ~/.show-and-tell/app to that folder, a path without spaces for Claude's commands.
#
# Where the tools come from (each can be overridden):
#   Python      PYTHON_TARBALL, else python-build-standalone's latest 3.12 (install_only_stripped)
#   ffmpeg      FFMPEG_DIR (with ffmpeg and ffprobe), else the ones on PATH if they're self-contained static
#               builds for this chip, else static builds from ffmpeg.martin-riedl.de
#   whisper     WHISPER_SERVER, else one on PATH if self-contained, else built from whisper.cpp (needs git and
#               cmake). If none, the app transcribes with faster-whisper instead.
set -euo pipefail
SKILL="$(cd "$(dirname "$0")/.." && pwd)"
ARCH="$(uname -m)"                                   # x86_64 or arm64
NODE_ARCH="$(printf %s "$ARCH" | sed 's/x86_64/x64/')"
ID=dev.show-and-tell.app
CACHE="${SHOW_AND_TELL_BUILD_CACHE:-$HOME/.show-and-tell/build-cache}/$ARCH"
OUT="$SKILL/dist"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
RT="$WORK/runtime"

step() { printf '\n\033[1m%s\033[0m\n' "$*"; }
die() { echo "$*" >&2; exit 1; }
[ "$(uname)" = "Darwin" ] || die "The app is for macOS."
command -v npm >/dev/null || die "npm is missing. Install Node, then run this again."
command -v swiftc >/dev/null || die "swiftc is missing. Run: xcode-select --install"
mkdir -p "$CACHE" "$OUT" "$RT/bin"

# A binary is fit to ship when it's built for this chip and links only to macOS's own libraries.
self_contained() {
  [ -f "$1" ] && lipo -archs "$1" 2>/dev/null | tr ' ' '\n' | grep -qx "$ARCH" || return 1
  ! otool -L "$1" | tail -n +2 | awk '{print $1}' | grep -vqE '^(/System/Library/|/usr/lib/)'
}
fetch() {  # url dest: download once into the cache
  [ -s "$2" ] || { echo "  downloading $1"; curl -fL --retry 3 -o "$2.part" "$1" && mv "$2.part" "$2"; }
}

step "1/7 The skill's files"
mkdir -p "$RT/recorder"
cp -R "$SKILL/SKILL.md" "$SKILL/logo.svg" "$SKILL/references" "$SKILL/agents" "$RT/"
rsync -a --exclude __pycache__ --exclude '*.pyc' "$SKILL/scripts" "$RT/"
cp -R "$SKILL/recorder/dist" "$SKILL/recorder/vendor" "$SKILL/recorder/canvas-kit.js" "$RT/recorder/"
# Claude runs these from ~/.show-and-tell/app with the app's Python, not from ~/.claude/skills.
find "$RT" -name '*.md' -print0 | xargs -0 sed -i '' \
  -e 's#python3 ~/\.claude/skills/show-and-tell/#~/.show-and-tell/app/python/bin/python3 ~/.show-and-tell/app/#g' \
  -e 's#~/\.show-and-tell/venv/bin/python#~/.show-and-tell/app/python/bin/python3#g' \
  -e 's#~/\.claude/skills/show-and-tell#~/.show-and-tell/app#g'
mkdir -p "$RT/.claude-plugin" "$RT/skills/show-and-tell"
VERSION="$(node -p 'require(process.argv[1]).version' "$SKILL/desktop/package.json")"
printf '{\n  "name": "show-and-tell",\n  "version": "%s",\n  "description": "Screen-recorded conversations with Claude, with a Canvas for its replies."\n}\n' \
  "$VERSION" > "$RT/.claude-plugin/plugin.json"
cp "$RT/SKILL.md" "$RT/skills/show-and-tell/SKILL.md"

step "2/7 Python"
if [ -n "${PYTHON_TARBALL:-}" ]; then TARBALL="$PYTHON_TARBALL"; else
  URL="$(curl -fsSL https://api.github.com/repos/astral-sh/python-build-standalone/releases/latest | node -e '
    let s = ""; process.stdin.on("data", (d) => s += d).on("end", () => {
      const re = new RegExp(`^cpython-3\\.12\\.\\d+\\+\\d+-${process.argv[1]}-apple-darwin-install_only_stripped\\.tar\\.gz$`);
      const a = JSON.parse(s).assets.find((x) => re.test(x.name));
      if (!a) process.exit(1); console.log(a.browser_download_url);
    });' "$ARCH")" || die "Couldn't find a Python build for $ARCH (set PYTHON_TARBALL to a python-build-standalone tarball)."
  TARBALL="$CACHE/$(basename "$URL")"; fetch "$URL" "$TARBALL"
fi
tar -xzf "$TARBALL" -C "$RT"                      # unpacks to python/
PY="$RT/python/bin/python3"
"$PY" -m pip install --quiet --disable-pip-version-check faster-whisper "av<19" numpy kokoro-onnx soundfile  # av 19 breaks faster-whisper 1.2
"$PY" -m pip uninstall --quiet -y pip
"$PY" -m compileall -q "$RT/python/lib" "$RT/scripts" >/dev/null || true   # nothing gets written into the app later
"$PY" -c "import faster_whisper, kokoro_onnx, numpy, soundfile; print('  packages OK')"

step "3/7 ffmpeg and ffprobe"
for tool in ffmpeg ffprobe; do
  src="${FFMPEG_DIR:+$FFMPEG_DIR/$tool}"
  if [ -z "$src" ] && self_contained "$(command -v $tool || true)"; then src="$(command -v $tool)"; fi
  if [ -z "$src" ]; then
    zip="$CACHE/$tool.zip"
    fetch "https://ffmpeg.martin-riedl.de/redirect/latest/macos/$(printf %s "$ARCH" | sed 's/x86_64/amd64/')/release/$tool.zip" "$zip"
    rm -rf "$WORK/$tool" && mkdir -p "$WORK/$tool" && unzip -q -o "$zip" -d "$WORK/$tool"
    src="$WORK/$tool/$tool"
  fi
  self_contained "$src" || die "$src isn't a self-contained $ARCH build of $tool."
  cp "$src" "$RT/bin/$tool"; chmod +x "$RT/bin/$tool"
  echo "  $tool: $("$RT/bin/$tool" -version | head -1)"
done

step "4/7 whisper-server"
src="${WHISPER_SERVER:-}"
if [ -z "$src" ] && self_contained "$(command -v whisper-server || true)"; then src="$(command -v whisper-server)"; fi
if [ -z "$src" ] && command -v cmake >/dev/null && command -v git >/dev/null; then
  W="$CACHE/whisper.cpp"
  [ -d "$W" ] || git clone --quiet --depth 1 https://github.com/ggml-org/whisper.cpp "$W"
  cmake -S "$W" -B "$W/build" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DWHISPER_SDL2=OFF \
    -DGGML_METAL_EMBED_LIBRARY=ON -DCMAKE_OSX_ARCHITECTURES="$ARCH" >/dev/null
  cmake --build "$W/build" --config Release --target whisper-server -j >/dev/null
  src="$W/build/bin/whisper-server"
fi
if [ -n "$src" ] && self_contained "$src"; then
  cp "$src" "$RT/bin/whisper-server"; chmod +x "$RT/bin/whisper-server"; echo "  whisper-server included"
else
  echo "  No self-contained whisper-server (install cmake to build one). The app will use faster-whisper."
fi

step "5/7 The Swift helpers"
for name in overlay camera screen; do
  swiftc -O "$SKILL/scripts/$name.swift" -o "$RT/bin/$name"
  echo "  $name built"
done

step "6/7 The app"
cd "$SKILL/desktop"
npm ci --no-fund --no-audit --silent
chmod +x node_modules/node-pty/prebuilds/darwin-*/spawn-helper   # the npm package ships it without the bit
cat > "$WORK/info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>NSMicrophoneUsageDescription</key><string>Show &amp; Tell records your voice with your clips.</string>
<key>NSCameraUsageDescription</key><string>Show &amp; Tell can add your camera to your clips.</string>
<key>NSScreenCaptureUsageDescription</key><string>Show &amp; Tell records the screen or window you pick.</string>
</dict></plist>
PLIST
npx electron-packager . "Show & Tell" --platform=darwin --arch="$NODE_ARCH" --out="$WORK/pkg" --no-asar --quiet \
  --app-bundle-id="$ID" --app-version="$VERSION" --icon="$SKILL/scripts/assets/ShowAndTell.icns" \
  --extend-info="$WORK/info.plist" --app-category-type=public.app-category.developer-tools
APP="$(find "$WORK/pkg" -maxdepth 2 -name 'Show & Tell.app' | head -1)"
ditto "$RT" "$APP/Contents/Resources/runtime"
# Signed ad hoc (every binary inside, then the app), identified by its bundle ID rather than this build's
# hash, so macOS keeps the microphone and screen permissions across updates.
find "$APP/Contents/Resources/runtime" -type f \( -perm -u+x -o -name '*.so' -o -name '*.dylib' \) -print0 |
  while IFS= read -r -d '' f; do
    file -b "$f" | grep -q Mach-O && codesign --force -s - "$f" 2>/dev/null || true
  done
codesign --force --deep -s - "$APP"
codesign --force -s - -r="designated => identifier \"$ID\"" "$APP"
"$APP/Contents/Resources/runtime/python/bin/python3" -c "import faster_whisper, kokoro_onnx" || die "The app's Python doesn't run."

step "7/7 The disk image"
DMG="$OUT/Show-and-Tell-$VERSION-$ARCH.dmg"
mkdir -p "$WORK/dmg"
ditto "$APP" "$WORK/dmg/Show & Tell.app"
ln -s /Applications "$WORK/dmg/Applications"
rm -f "$DMG"
hdiutil create -quiet -volname "Show & Tell" -srcfolder "$WORK/dmg" -fs HFS+ -format UDZO "$DMG"
echo
echo "Built: $DMG ($(du -h "$DMG" | cut -f1))"
echo "Open it, drag Show & Tell to Applications, then right-click it and choose Open the first time (it's signed ad hoc)."
