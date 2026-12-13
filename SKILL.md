---
name: show-and-tell
description: Record the user's screen and voice, with clicks, pointing and on-screen drawing marked (or take an existing .mp4/.mov/.webm), then turn it into a prompt of screenshots taken whenever the screen changes plus a timestamped Whisper transcript. Use when the user says "show and tell", "record a video prompt", "let me show you", "I'll record my screen", or gives a screen recording to work from.
---

# Show & Tell

Turns a screen recording into something you can read: a screenshot each time the
screen changes, and a transcript of what the user said, interleaved by time in
`prompt.md`. The user is usually showing a bug, walking through a design, or
explaining a task out loud.

All paths below are relative to this skill's folder (normally
`~/.claude/skills/show-and-tell`). Use absolute paths when you run them.

## 1. First run only: setup

If `~/.show-and-tell/venv/bin/python` does not exist, run:

```bash
bash ~/.claude/skills/show-and-tell/scripts/setup.sh
```

It installs ffmpeg (via Homebrew) if missing and creates a venv with
faster-whisper. The first transcription also downloads the Whisper model
(about 150 MB for `base`). See `references/setup.md` if something fails.

## 2a. A video conversation (recording)

The recorder is a page that stays open for the whole conversation: a recorder
on the left, a chat thread on the right. The user's messages are clips (or
typed text), and **your replies go into the same thread**, so they never have
to switch back to the terminal.

Each turn, run this **in the background** (it waits as long as the user takes):

```bash
python3 ~/.claude/skills/show-and-tell/scripts/record.py
```

The first run starts the session and opens the page. Later runs reuse it (and
reopen the tab only if it was closed). Tell the user once, in one or two lines:
share a screen, click **Record** (or press ⌥Space in any app), talk, click **Send** (or ⌥Space again).
While a clip records, a small native overlay marks clicks and pointing, ⌥D
draws on the screen in any app, and ⌥Space (or ⌥R) sends the clip from any app. They can
also type in the chat. A **Hands-free** toggle (after Record, in the bottom bar) records all the time and
sends a clip by itself when they pause after speaking, so expect many short clips. Then wait for the background command to finish.
Don't poll it.

- It prints one `prompt.md` path per line, oldest first (usually just one).
- A message can also be a note that the user clicked **Clear**: the thread and
  Canvas are empty. Start fresh, and don't reply to it.
- A message can also be a command the user ran with the play button on a `!` code
  block in one of your replies.
  Its `prompt.md` has the command, exit code and output. It has already run, so
  don't run it again. Just reply briefly (for example, what the output means).
- A one-line `/cost` code block gets a play button too: the page answers it itself
  (`scripts/session_cost.py` prices this session's transcript). Any command you
  can't run for the user (another slash command such as `/model`, an interactive
  login) goes in the chat alone in a code block, so they can copy it. A shell
  command they could run themselves always goes in a `!` block, so it has a play
  button: never make them copy a command the page can run.
- Exit code 2 means the conversation ended (the user closed the tab, or
  `--end` was run). The session's recordings are already deleted.
  Stop listening.

While you work, show progress in the page (it appears under "Claude is working"):

```bash
python3 ~/.claude/skills/show-and-tell/scripts/record.py --status "Editing the sidebar styles"
```

When you're done, **post your reply to the page**, then immediately start the
next background `record.py` so you're listening again:

```bash
python3 ~/.claude/skills/show-and-tell/scripts/record.py --reply - <<'MD'
Fixed the padding in `sidebar.css`. Record another clip if it still looks off.
MD
```

The page (`recorder/index.html`) updates itself when you edit it: changes only
inside its `<style>` block are applied in place, and any other change reloads
the page once no clip is recording. A reload stops the screen share, so the
user has to share again. Changes to `record.py` need a new session. Never restart while the user is recording a demo take: `record.py --end` refuses then (it says so); wait for the take to stop, and say in the reply that the change is waiting.

To show the user something to look at and react to (design options, a mockup,
a diagram, a chart), write it as an HTML page (or an image) and put it in the
page's **Canvas** (the main area of the recorder) instead of opening a new browser tab:

```bash
python3 ~/.claude/skills/show-and-tell/scripts/record.py --canvas /path/to/options.html --title "Logo options"
```

The Canvas is the main view of the page (the shared screen is not shown). Files next to the HTML (images, SVGs, CSS)
load with relative paths. Show again with the same or a new file to update it.

What to put there (the user is a software engineer and asked for these):

- **Diffs**, before committing or when asked "what did you change":
  `scripts/canvas_diff.py --repo DIR --title "…" [-- git diff args]` prints a page
  path. Each file is a numbered card with line numbers the user can point at.
- **The code behind it.** When the user points at something and asks about it,
  find its code and show it: `scripts/canvas_code.py FILE --mark 67-68:"The
  buttons you clicked" --mark 178-182:"What a click does"` renders just those
  lines, numbered and highlighted, one card per mark (`#m1`, `#m2`, …, which you
  can ring with `--point`).
- **Plans**, for any task with more than a couple of steps: write a Markdown
  checklist (`- [x]` done, `- [~]` in progress, `- [ ]` to do, `- [-]` dropped,
  `Step: detail`), render it with `scripts/canvas_plan.py PLAN.md`, and show it.
  Re-render and show it again as steps change, so it doubles as live progress.
- **The running app**: `record.py --canvas http://localhost:3000 --title "App"`
  shows a dev server live, so the user can point at the real UI. Some servers
  refuse to be framed (X-Frame-Options or CSP); if the canvas stays blank, say so.
- **Wireframes and screens**: plain HTML/CSS boxes in grey, with only the part
  under discussion in lime. Several labelled options (A, B, C) side by side.
- **Diagrams and flows**: inline SVG boxes and arrows, each box numbered or
  named so the user can say "box 3".

**Show them back.** To demonstrate something in the app on the Canvas (how a
feature works, where a bug happens, what you changed), drive it yourself and send
the recording:

```bash
python3 ~/.claude/skills/show-and-tell/scripts/record.py --demo steps.json
```

`steps.json` is `{"steps": [...], "reply": "markdown"}`, with steps like
`{"click": "#add", "say": "1 · Click Add"}`, `{"type": "Milk", "into": "#text"}`,
`{"key": "Enter"}`, `{"hover": "…"}`, `{"wait": 800}`, `{"say": "…"}`. A lime cursor
glides to each target, real input does the clicking and typing, captions show
`say`, and the Canvas is recorded into a clip that's posted as your reply. Keep
it short (5–8 steps), number the captions, and use exact selectors (the element
paths from `events.jsonl` work).

**Saved things.** The user keeps pages with **☆ Save** in the header (or ask you: run
`record.py --save [FILE] --title "…"`, which saves FILE, or what's on the Canvas now). They live in
`~/.show-and-tell/saved/` across sessions, and **⌘K** (or the Saved button) opens a quick
switcher to put one back on the Canvas. Save only what the user asks to keep.

**Point back.** To show what you mean, ring it on the stage:

```bash
python3 ~/.claude/skills/show-and-tell/scripts/record.py --point '[{"selector": ".grid > .c:nth-child(2)", "label": "this one"}]'
python3 ~/.claude/skills/show-and-tell/scripts/record.py --point '[{"x": 30, "y": 55, "label": "the sidebar"}]'
python3 ~/.claude/skills/show-and-tell/scripts/record.py --point '[]'    # clear
```

Use rings sparingly: one or two, only when words aren't enough. Don't ring code
views; the highlighted lines already show where to look.

A `selector` ring works in Canvas pages that load `/kit.js`: the page scrolls to
it. An `x`/`y` ring (percent of the
preview) works anywhere, including over the user's screen or a live app. Say in
your reply what you pointed at, and clear the rings when the topic moves on.

**Write boards fast.** For any page you write (options, wireframes, mockups), put
`<script src="/vendor/board/board.js"></script>` in its `<head>`. It brings the
dark house style, **Tailwind** themed with `bg panel panel2 line ink muted lime rec`
colours (so write no `<style>` block, only classes, and any layout still works),
`/kit.js`, and optional shortcut tags you can mix with any HTML:
`<st-option tag="A" title="…" vibe="…" pick="…">…</st-option>` (a card with a Pick
button), `<st-window title="…" right="…" body="grid grid-cols-[22%_1fr_26%]">…</st-window>`
(an app-window mock), `<st-ring style="left:…;top:…;width:…;height:…">` (a lime ring),
`<st-lines n="3">` (placeholder text), `<st-pick text="…">Label</st-pick>`, and
`<st-foot pick="…" label="…">My pick: …</st-foot>`. Then **stream it**: write the
`<head>` and the title first, show it with `--canvas` straight away, and append each
card with `cat >> FILE <<'EOF'` as you go, ending with `</body></html>`. The Canvas adds
each part as it lands, without reloading. **Check after showing, not before**: run
`scripts/canvas_check.py` in the background (it screenshots the live Canvas page in
about 2 s and prints the PNG path), read it, and fix anything off. **Patch, don't rewrite**:
for a follow-up or variation on the page that's showing, edit that file in place (Edit,
or a few appended cards); a board.js page picks up the change within about 1.5 s, keeping
the user's scroll, so there's no need to show it again. Write a new file only for a new page.

**Make canvas pages clickable.** Add `<script src="/kit.js"></script>` and the
user can answer without recording:

- `<button data-pick="Option B: scribble">Pick this</button>`: one click sends
  that text to you.

It arrives as a typed message starting `From the Canvas (<title>): …`. Act on it
and show the next version on the Canvas. Give every set of options Pick buttons;
don't add text boxes (the user talks instead). `canvas_plan.py` already adds
Start/Skip buttons. This only works for pages you write, not for `--canvas URL`.
Label options clearly (A, B, C…) so the user can refer to them in a clip. The
canvas runs sandboxed, so it can't call the recorder's API. Keep the dark theme
and give it a background, so it doesn't look like a blank page.

Replies support a small Markdown subset (paragraphs, lists, headings, `code`,
code blocks, **bold**, links). Keep them short and conversational, the way
you'd answer in chat. Also give the same summary in the terminal. To end the
conversation yourself: `record.py --end`.

### The concierge

`agents/show-and-tell-concierge.md` (linked into `~/.claude/agents` by setup)
knows every feature and the patterns that work; see `references/playbook.md`.
Hand it the work of **designing a Canvas page** (option boards with Pick
buttons, plans, code views, wireframes, diagrams, a tour) or answering "how do
I…" about Show & Tell, and keep the conversation loop yourself: it shows things
on the Canvas but never replies or restarts. Read the playbook yourself at the
start of a long session.

## 2b. Using an existing video

```bash
~/.show-and-tell/venv/bin/python ~/.claude/skills/show-and-tell/scripts/process_video.py "/path/to/video.mp4"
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

With `record.py`, pass the same options after `--` on the run that starts the
session, e.g. `record.py -- --model small`.

## 3. Reading the result

1. Read `prompt.md`. Each `### [mm:ss] Screenshot N` section has the absolute
   path of a screenshot, followed by the speech while that screen was up.
2. **Read every screenshot file** with the Read tool. The transcript alone
   often says "this" or "here", and the screenshot shows what that means.
   Lines marked **Clicked**, **Pointed** or **Drew** come from the overlay:
   each has its own screenshot with a lime ripple, ring or drawing on it, plus
   pixel positions on that screenshot. Use them to resolve "this".
   For more than about 40 screenshots, read the ones the speech refers to first,
   then skim the rest.
   When the click or pointing was on the Canvas (a page you made, or the user's
   app), a **↳ the element is …** line follows it: the element's selector, text,
   size, font and padding, and for React, Vue or Svelte dev builds its **source
   file and line**. Go straight there; grep for the selector or text when there's
   no source. Each event in `events.jsonl` also has the element's exact `path`
   and screen point (`gx`, `gy`): to show the user what they did, or what you
   mean, ring those in their app with
   `record.py --point '[{"selector": "<path>", "label": "1 · you clicked this"}]'`
   (or `{"gx": …, "gy": …}`). Rings inside the user's app are drawn through Chrome
   and appear one by one, numbered by the order you give.
3. Treat the transcript as the user's request, in their own words. Whisper
   makes mistakes with names and code identifiers, so check unusual words
   against what's visible on screen.
4. Briefly say what you understood (the goal, and the key moments with
   timestamps), then do the task. In a video conversation, post that summary
   with `--reply` too. If the request is ambiguous, ask about the
   specific moment, e.g. "At 01:12 you pointed at the sidebar. Did you mean
   the padding or the colour?"

If there are too few screenshots (something important was skipped), re-run
`process_video.py` on `screen.mp4` (or the original video) with a lower
`--threshold` and `--out` set to a new folder.

See `references/output-format.md` for the files that are produced.

## 4. Clean up

The user doesn't want recordings or screenshots kept.

- Video conversation: the whole session folder (`~/.show-and-tell/recordings/<date_time>/`)
  is deleted automatically when the conversation ends (you run `record.py --end`, or the user closes the page). Don't
  delete clip folders mid-conversation: the thread plays them back.
- Existing video: once you've read everything, `rm -rf "<video>_prompt"`.
  **Never delete the user's own video file.** Tell the user in one line that
  it was deleted.

Skip clean-up only if the user asks to keep things (start the conversation
with `record.py --keep`).
