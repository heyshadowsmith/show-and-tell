# <img src="logo.svg" width="32" height="32" alt="" align="top"> show-and-tell

A Claude Code skill that turns a screen recording into a prompt.

Record your screen and voice in the browser (or use any existing `.mp4`), and the
skill gives Claude Code:

- a screenshot each time the screen changes and settles
- a timestamped transcript of what you said, made locally with Whisper
- `prompt.md`, which interleaves the two by time

It's good for showing Claude a bug, walking through a design, or explaining a task out loud.

## Install

```bash
git clone https://github.com/heyshadowsmith/show-and-tell ~/.claude/skills/show-and-tell
bash ~/.claude/skills/show-and-tell/scripts/setup.sh   # ffmpeg + faster-whisper
```

## Use

In Claude Code:

- "show and tell" (or "record a video prompt") opens the recorder. Record a clip, click **Send to Claude**, and Claude replies in the same page. When a reply has a command block starting with `!`, click its play button to run it.
- "use this video as a prompt: ~/Desktop/bug.mp4" processes an existing file.

Or run the scripts directly:

```bash
python3 scripts/record.py                                   # record, then process
~/.show-and-tell/venv/bin/python scripts/process_video.py video.mp4   # existing video
```

See [SKILL.md](SKILL.md) for how Claude uses it, and [references/](references/) for
the output format and troubleshooting.
