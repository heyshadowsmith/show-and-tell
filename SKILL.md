---
name: video-prompt
description: Record the user's screen and webcam (or take an existing .mp4/.mov/.webm), then turn it into a prompt of screenshots taken whenever the screen changes plus a timestamped Whisper transcript. Use when the user says "record a video prompt", "let me show you", "I'll record my screen", or gives a screen recording to work from.
---

# Video prompt

Turns a screen recording into something you can read: a screenshot each time the
screen changes, and a transcript of what the user said, interleaved by time in
`prompt.md`. The user is usually showing a bug, walking through a design, or
explaining a task out loud.

All paths below are relative to this skill's folder (normally
`~/.claude/skills/video-prompt`). Use absolute paths when you run them.

## 1. First run only: setup

If `~/.video-prompt/venv/bin/python` does not exist, run:

```bash
bash ~/.claude/skills/video-prompt/scripts/setup.sh
```

It installs ffmpeg (via Homebrew) if missing and creates a venv with
faster-whisper. The first transcription also downloads the Whisper model
(about 150 MB for `base`). See `references/setup.md` if something fails.

## 2a. Recording a new video

Run the recorder **in the background** (it waits for as long as the user
records, which can be longer than a foreground command is allowed to run):

```bash
python3 ~/.claude/skills/video-prompt/scripts/record.py
```

It opens a recorder page in the browser. Tell the user, in one or two lines:
pick a screen, click Start, talk through what they want, and click
**Stop and send to Claude** when done. Then wait for the background command
to finish. Don't poll it in a loop.

- The last line of its output is the path to `prompt.md`.
- Exit code 2 means the user clicked Cancel. Ask what they want to do instead.
- Recordings are saved in `~/video-prompts/<date_time>/`.

## 2b. Using an existing video

```bash
~/.video-prompt/venv/bin/python ~/.claude/skills/video-prompt/scripts/process_video.py "/path/to/video.mp4"
```

The output goes to `<video>_prompt/` next to the video, and the last line printed is the
path to `prompt.md`. Long videos take a while to transcribe (roughly 1 minute
per 5 to 10 minutes of audio on Apple Silicon with `base`), so run videos
longer than 10 minutes in the background.

Useful options (run with `--help` for all of them):
- `--mask 0.75,0.7,0.25,0.3` ignores part of the frame when looking for
  changes, e.g. a webcam bubble already burned into the video.
- `--threshold 0.01` takes more screenshots; `0.05` takes fewer.
- `--model small` gives a more accurate transcript, but is slower.
- `--language en` skips language detection.

With `record.py`, pass the same options after `--`, e.g.
`record.py -- --model small`.

## 3. Reading the result

1. Read `prompt.md`. Each `### [mm:ss] Screenshot N` section has the absolute
   path of a screenshot, followed by the speech while that screen was up.
2. **Read every screenshot file** with the Read tool. The transcript alone
   often says "this" or "here", and the screenshot shows what that means.
   For more than about 40 screenshots, read the ones the speech refers to first,
   then skim the rest.
3. Treat the transcript as the user's request, in their own words. Whisper
   makes mistakes with names and code identifiers, so check unusual words
   against what's visible on screen.
4. Briefly say what you understood (the goal, and the key moments with
   timestamps), then do the task. If the request is ambiguous, ask about the
   specific moment, e.g. "At 01:12 you pointed at the sidebar. Did you mean
   the padding or the colour?"

If there are too few screenshots (something important was skipped), re-run
`process_video.py` on `screen.mp4` (or the original video) with a lower
`--threshold` and `--out` set to a new folder.

See `references/output-format.md` for the files that are produced.
