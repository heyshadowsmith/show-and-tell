# <img src="logo.svg" width="32" height="32" alt="" align="top"> show-and-tell

Talk to Claude Code by showing it your screen.

A Claude Code skill that turns the conversation into a screen recording. You point,
click, draw and talk; Claude sees screenshots of every change and a transcript of
what you said, then replies in the same window. It can also show you things back:
options to pick from, a plan, a diff, or your running app.

It's good for showing Claude a bug, walking through a design, or explaining a task
out loud, without typing a prompt.

## What it does

**You show**

- **Record a clip.** One click, <kbd>Space</kbd> (or <kbd>⌥</kbd><kbd>R</kbd> from any app) starts recording
  your whole screen and your voice right away. A red frame
  goes around the screen while it records.
- **Point and ask.** Click, or hold the pointer still, and say "this". Claude gets
  a screenshot with the spot marked.
- **Draw on screen.** <kbd>⌥</kbd><kbd>D</kbd> in any app, circle or underline,
  <kbd>⌥</kbd><kbd>D</kbd> again.
- **Send from anywhere.** While recording, **Discard** and **Send to Claude**
  (with the timer) float above every app, right where the page's own buttons are.

**Claude tells, and shows back**

- **Replies in the same window**, with a notice in the screen's bottom-left corner
  and a lime light around the screen edge while it works.
- **The Canvas.** The main area of the page is Claude's: design options with
  **Pick** buttons, a plan with **Start** / **Skip**, a readable diff of what it
  changed, wireframes, diagrams, or your app's dev server, live.
- **Points back.** Claude can ring the thing it means, on the Canvas or anywhere
  on the preview.
- **Runs commands for you.** A reply's command block that starts with `!` gets a
  play button: click it and the output comes back into the conversation.

Everything stays on your Mac: transcripts are made locally with Whisper, and a
conversation's recordings are deleted when it ends.

## Install

Download **Show-and-Tell-<version>-<chip>.dmg** (`arm64` for Apple Silicon, `x86_64` for Intel), open it and
drag **Show & Tell** to Applications. The first time, right-click it and choose **Open** (it's signed ad hoc).
Its first launch downloads the speech and voice models (about 270 MB) and asks for microphone and Screen
Recording access. That's all: Python, ffmpeg, Whisper and the helpers are inside the app, and it doesn't need
Homebrew, Xcode or anything in `~/.claude`. You only need [Claude Code](https://claude.com/claude-code).

To build the DMG yourself, on a Mac with the chip you're building for (needs Node and Xcode's command line tools):

```bash
bash scripts/build_dmg.sh   # writes dist/Show-and-Tell-<version>-<chip>.dmg
```

### As a Claude Code skill (optional)

To use Show & Tell from any terminal, with the recorder in Chrome:

```bash
git clone https://github.com/heyshadowsmith/show-and-tell ~/.claude/skills/show-and-tell
bash ~/.claude/skills/show-and-tell/scripts/setup.sh   # ffmpeg, faster-whisper, the overlay
```

`setup.sh` uses Homebrew. Google Chrome is needed in this mode. `scripts/build_app.sh` builds a lighter app
that runs from this folder instead of carrying its own copy, which is handy while working on Show & Tell.

### The Mac app

Open **Show & Tell** from Spotlight, Launchpad or the Dock, with no Claude session running. Record or type
right away: messages wait until a Claude connects. Pick a folder and click **Start Claude**, or open the
terminal (<kbd>⌃</kbd><kbd>`</kbd>) and type `claude`: it's already connected. A `claude` with a prompt
or a subcommand runs as usual, and `command claude` always starts a plain one. Quitting the app ends the
conversation and deletes its recordings.

## Use

In Claude Code, say **"show and tell"**. The recorder opens in its own Chrome
window, already sharing your screen. Record a clip, click **Send to Claude**, and
keep the conversation going from there. Close the window to end it.

Already have a video? "Use this video as a prompt: ~/Desktop/bug.mp4" turns an
existing `.mp4`, `.mov` or `.webm` into a prompt.

Or run the scripts directly:

```bash
python3 scripts/record.py                                             # the conversation
~/.show-and-tell/venv/bin/python scripts/process_video.py video.mp4   # an existing video
```

See [SKILL.md](SKILL.md) for how Claude uses it, and [references/](references/) for
the output format and troubleshooting.
