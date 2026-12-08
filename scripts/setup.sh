#!/usr/bin/env bash
# One-time setup for the show-and-tell skill.
# Checks for ffmpeg and creates a Python venv at ~/.video-prompt/venv with faster-whisper.
set -euo pipefail

VENV="$HOME/.video-prompt/venv"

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
"$VENV/bin/python" -m pip install --quiet faster-whisper numpy

# The overlay for clicks, pointing and drawing (macOS only; optional).
if [ "$(uname)" = "Darwin" ] && command -v swiftc >/dev/null 2>&1; then
  mkdir -p "$HOME/.video-prompt/bin"
  swiftc -O "$(dirname "$0")/overlay.swift" -o "$HOME/.video-prompt/bin/overlay" && echo "Overlay built."
fi

"$VENV/bin/python" -c "import faster_whisper, numpy; print('show-and-tell setup OK (faster-whisper', faster_whisper.__version__ + ')')"
