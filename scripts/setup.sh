#!/usr/bin/env bash
# One-time setup for the video-prompt skill.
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

"$VENV/bin/python" -c "import faster_whisper, numpy; print('video-prompt setup OK (faster-whisper', faster_whisper.__version__ + ')')"
