# Setup and troubleshooting

## Requirements
- macOS or Linux with Python 3.9+
- ffmpeg and ffprobe on PATH (`brew install ffmpeg`)
- A Chromium browser (Chrome, Arc, Edge, Brave) for the recorder. Safari and Firefox
  work too, but Chrome gives the most reliable screen and tab audio capture.

`scripts/setup.sh` creates `~/.show-and-tell/venv` with `faster-whisper` and `numpy`.
Whisper models are cached by Hugging Face in `~/.cache/huggingface/`.

On macOS with Homebrew it also installs **whisper.cpp** (`brew install whisper-cpp`) and downloads
its base model to `~/.show-and-tell/models/ggml-base.bin`. Then each video conversation runs a
`whisper-server` with the model loaded on the GPU, and clips are transcribed *while you talk*
(up to each pause), so only the last few seconds are left when you hit Send. For another model
size, put `ggml-<size>.bin` in that folder and start with `record.py -- --model <size>`. Without
whisper.cpp, faster-whisper transcribes after Send, in a worker that keeps the model loaded.

## Common problems

**The browser didn't open.** Copy the `http://localhost:<port>/` URL the script printed
into a browser yourself. `--port 8765` fixes the port number.

**"Screen sharing was not started" / macOS permission prompt.** The first time,
macOS asks for Screen Recording permission for the browser under
System Settings > Privacy & Security > Screen & System Audio Recording.
After allowing it, the browser has to be restarted.

**Camera or mic blocked.** Allow them for `localhost` in the address bar's site
settings. The recorder still records the screen without them.

**Transcript is empty.** Check that the right microphone is the system default
and that Chrome is allowed to use it.

**Model download fails.** Pass `--model tiny` to try a smaller model, or
`--no-transcript` to get screenshots only.

**Too many / too few screenshots.** Adjust `--threshold` (default 0.02 = 2% of the
screen must change). A webcam bubble that's already in the video can cause extra
screenshots: ignore its area with `--mask`.
