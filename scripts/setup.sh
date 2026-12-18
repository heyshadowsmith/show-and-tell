#!/usr/bin/env bash
# One-time setup for the show-and-tell skill.
# Checks for ffmpeg and creates a Python venv at ~/.show-and-tell/venv with faster-whisper.
set -euo pipefail

VENV="$HOME/.show-and-tell/venv"

if ! command -v ffmpeg >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    echo "Installing ffmpeg with Homebrew..."
    brew install ffmpeg
  else
    echo "ffmpeg is missing. Install it (macOS: brew install ffmpeg) and run this again." >&2
    exit 1
  fi
fi

if [ ! -x "$VENV/bin/python" ]; then
  echo "Creating $VENV ..."
  mkdir -p "$(dirname "$VENV")"
  python3 -m venv "$VENV"
fi

"$VENV/bin/python" -m pip install --quiet --upgrade pip
"$VENV/bin/python" -m pip install --quiet faster-whisper "av<19" numpy  # av 19 breaks faster-whisper 1.2 (metadata_errors)

# whisper.cpp (optional, macOS with Homebrew): transcribes on the GPU while you talk, so a clip is
# ready almost as soon as you send it. Without it, faster-whisper does the transcript after Send.
if [ "$(uname)" = "Darwin" ] && command -v brew >/dev/null 2>&1; then
  command -v whisper-server >/dev/null 2>&1 || { echo "Installing whisper.cpp with Homebrew..."; brew install whisper-cpp; }
  MODEL="$HOME/.show-and-tell/models/ggml-base.bin"
  if [ ! -s "$MODEL" ]; then
    echo "Downloading the whisper.cpp base model (~150 MB)..."
    mkdir -p "$(dirname "$MODEL")"
    curl -fsSL -o "$MODEL.part" https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin && mv "$MODEL.part" "$MODEL"
  fi
fi

# The overlay for clicks, pointing and drawing (macOS only; optional).
if [ "$(uname)" = "Darwin" ] && command -v swiftc >/dev/null 2>&1; then
  mkdir -p "$HOME/.show-and-tell/bin"
  swiftc -O "$(dirname "$0")/overlay.swift" -o "$HOME/.show-and-tell/bin/overlay" && echo "Overlay built."
  # The camera bridge: your iPhone (Continuity Camera) as the camera, which Chrome can't list itself.
  swiftc -O "$(dirname "$0")/camera.swift" -o "$HOME/.show-and-tell/bin/camera" 2>/dev/null && echo "Camera bridge built."
fi

# Claude's voice: Kokoro-82M (Apache 2.0), about 120 MB, runs on the CPU faster than real time. Optional:
# without it, replies read aloud use the Mac's voices.
"$VENV/bin/python" -m pip install --quiet kokoro-onnx soundfile && {
  KDIR="$HOME/.show-and-tell/models/kokoro"
  mkdir -p "$KDIR"
  for f in kokoro-v1.0.int8.onnx voices-v1.0.bin; do
    [ -s "$KDIR/$f" ] || curl -fsSL -o "$KDIR/$f.part" "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/$f" \
      && mv "$KDIR/$f.part" "$KDIR/$f"
  done
  echo "Claude's voice (Kokoro) ready."
} || echo "Claude's voice (Kokoro) skipped: replies read aloud will use the Mac's voices."

# The Show & Tell concierge agent, linked into Claude Code's agents folder.
mkdir -p "$HOME/.claude/agents"
for f in "$(cd "$(dirname "$0")/.." && pwd)"/agents/*.md; do
  ln -sf "$f" "$HOME/.claude/agents/$(basename "$f")"
done
echo "Concierge agent linked into ~/.claude/agents."

"$VENV/bin/python" -c "import faster_whisper, numpy; print('show-and-tell setup OK (faster-whisper', faster_whisper.__version__ + ')')"
