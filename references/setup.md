# Setup and troubleshooting

## Requirements
- macOS or Linux with Python 3.9+
- ffmpeg and ffprobe on PATH (`brew install ffmpeg`)
- A Chromium browser (Chrome, Arc, Edge, Brave) for the recorder. Safari and Firefox
  work too, but Chrome gives the most reliable screen and tab audio capture.

`scripts/setup.sh` creates `~/.show-and-tell/venv` with `faster-whisper` and `numpy`.
Whisper models are cached by Hugging Face in `~/.cache/huggingface/`.

## Common problems

**The browser didn't open.** Copy the `http://localhost:<port>/` URL the script printed
into a browser yourself. `--port 8765` fixes the port number.

**"Screen sharing was not started" / macOS permission prompt.** The first time,
macOS asks for Screen Recording permission for the browser under
System Settings > Privacy & Security > Screen & System Audio Recording.
After allowing it, the browser has to be restarted.

**Camera or mic blocked.** Allow them for `localhost` in the address bar's site
settings. The recorder still records the screen without them.

**Transcript is empty.** Check that the right microphone is the system default,
or untick "Computer audio" if it was drowning out speech.

**Model download fails.** Pass `--model tiny` to try a smaller model, or
`--no-transcript` to get screenshots only.

**Too many / too few screenshots.** Adjust `--threshold` (default 0.02 = 2% of the
screen must change). A webcam bubble that's already in the video can cause extra
screenshots: ignore its area with `--mask`.
