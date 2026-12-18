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

## The Mac app

`bash scripts/build_dmg.sh` builds the one-download app (`dist/Show-and-Tell-<version>-<chip>.dmg`): Python,
ffmpeg, whisper-server and the Swift helpers ship inside it, Claude loads this skill as a plugin from it, and its
first launch fetches the models (`scripts/fetch_models.py`). In that build the skill lives at `~/.show-and-tell/app`.
`bash scripts/build_app.sh` builds a lighter **Show & Tell.app** that runs from this folder and installs it in /Applications. It opens the
recorder without a Claude session, runs the server itself, and has a terminal (⌃`) where `claude`, or the
**Start Claude** button, starts a session that connects by itself. When the app is open:

- Use the same commands as below; they find the app's conversation, from its terminal or any other. Never
  open the recorder in Chrome.
- Messages sent before you connected are waiting: the first listener run prints them all, oldest first.
- Don't run `record.py --end` unless the user asks: the app starts a new, empty conversation right away.
- The app's code is in `desktop/` (Electron; the terminal is `terminal.js`, the `claude` hook is `shell/`).
  It runs `scripts/` and `recorder/dist` from this folder, so only changes to `desktop/` need a rebuild
  (the user has to quit the app first).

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
also type in the chat. The conversation header has the set-up: change screen, camera, read aloud, record a demo take, and Clear (a trash can). Then wait for the background command to finish.
Don't poll it.

- It prints one `prompt.md` path per line, oldest first (usually just one). The server
  holds the request until something arrives, so it hears about a message at once.
- **Read while you talk:** while a clip is still recording, it may print a `draft.md`
  instead: what the user has said so far. Don't reply to it. Use the head start (read the
  code it's about, plan the page, set `--status`), then run the listener again: the full
  clip arrives when they press Send. (`--no-drafts` turns this off.)
  **Render while they talk:** when the draft clearly asks for a page (options, a plan, a
  board), put it up now: write `root = Board("…title from their words…", "", [...])` to a
  new `.oui` file and show it with `--canvas`, so the frame is on screen before they press
  Send. Fill it in once the full clip arrives (edit the same file: it updates in place).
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

**Reply first, then build.** As soon as you know what you'll do, post one line with
`--reply "…" --interim` (e.g. "On it: three options coming on the Canvas."). It shows at
once and keeps the message marked as being worked on, so the "working" line and your
`--status` stay up. The stage also shows a skeleton from the moment you pick up a message
until something new lands on the Canvas.

**Narrate as you go.** Every `--status "…"` is also a step in a progress log the thread
shows while you work (with the time since you started), and the reply that ends the turn
keeps them, folded. Post one for each real step, the same one-liners you'd write in the
terminal ("Reading the camera code", "Tests: 98 of 110 pass, fixing the menu one"), so a
long stretch of work never looks stalled.

When you're done, **post your reply to the page**, then immediately start the
next background `record.py` so you're listening again:

```bash
python3 ~/.claude/skills/show-and-tell/scripts/record.py --reply - <<'MD'
Fixed the padding in `sidebar.css`. Record another clip if it still looks off.
MD
```

The page is a Vue 3 + Vite app (`recorder/app`, UI SDK and Tailwind), served from
its build in `recorder/dist`. To change it, run `npm run dev` and start the session with
`SHOW_AND_TELL_UI=dev`: the page loads from Vite and every edit hot-reloads in place,
keeping the screen share. Then `npm run build` and commit `recorder/dist`; an open page
picks up a new build by reloading once no clip is recording (which stops the share).
`npm run test:e2e` must pass; see `tests/e2e/README.md`. Changes to `record.py` need a new session. Never restart while the user is recording a demo take: `record.py --end` refuses then (it says so); wait for the take to stop, and say in the reply that the change is waiting.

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
paths from `events.jsonl` work). To show the whole app instead of just the Canvas (a product tour,
anything in the header or conversation), add `"frame": "app"` to the spec: the clip is the entire
window, and selectors starting `app:` (e.g. `app:#hdVoiceSettings`) target the recorder itself. Hover
controls that change things (Clear, Record a demo) rather than clicking them. A step whose target is
missing stops the take, so nothing half-broken gets posted.

**Prove it works.** After fixing something the user can see, don't just say it's fixed: show it.
Write the steps that exercise it with `expect` checks (`{"expect": "#total", "text": "$12", "say":
"The total includes tax"}`), run `record.py --proof steps.json --before` **before** changing the code,
make the change, then run `record.py --proof steps.json`. It plays the steps on the Canvas, records
them, and posts a before/after clip side by side with a ✓/✗ checklist (exit 1 if a check fails:
fix it and run again). Skip `--before` when there's no "before" worth showing.
With Claude's voice (Kokoro) set up, `--demo` and `--proof` are **narrated**: every `say` (and each
check) is spoken into the clip, steps wait for their line, and a narrated before/after plays as
before-then-after rather than side by side. `"narrate": false` in the spec turns it off.
Every clip is checked before it's posted: videos playing in the page are paused first (a video's full
screen is closed), the take stops if the window is hidden or something goes full screen, and the
finished clip is measured (picture as long as the take, voice as long as the picture, first line on
time). If a check fails, nothing is posted and the command says why: fix that and run it again.
Write the narration like you're talking a teammate through it, not reading the screen: give each step
a `voice` line (what you say) separate from its short `say` caption, e.g. `{"click": "#buy", "say":
"Pay", "voice": "Let's check out."}`; a check's `voice` is your reaction when it passes ("And there it
is: twelve dollars, tax included."). Add an `intro` and `outro` (`--demo`), or `before_intro`,
`after_intro` and `outro` (`--proof`), so it opens with what we're looking at and ends with why it
matters. Use contractions, say numbers the way people do, one thought per line, and never read out
selectors or labels word for word.

**Quick edits (⌥E).** A prompt that starts with **Quick edit (⌥E)** came from the user holding ⌥E,
pointing at something and saying the change. Make it in their code right away (the ↳ lines name the
element and often its source), reply in one line with `file:line`, and don't build a Canvas page.

**Voice.** Replies read aloud use Kokoro (a local model `setup.sh` installs, kept loaded like Whisper) or the Mac's voices without it. When the setup line says replies are read aloud, write replies that sound right spoken:
short sentences, the point first, no tables; code still goes in code blocks (it isn't read out).

**Saved things.** The user keeps pages with **☆ Save** in the header (or ask you: run
`record.py --save [FILE] --title "…"`, which saves FILE, or what's on the Canvas now). They live in
`~/.show-and-tell/saved/` across sessions, and **⌘K** (or the Saved button) opens a quick
switcher to put one back on the Canvas. Save only what the user asks to keep.

**Operate the page.** The recorder's controls are UI SDK components with an agent bridge:
`record.py --ui snapshot` lists them (label, state, actions: e.g. the Record ▾ menu and its
items), and `record.py --ui act '[{"ref": "Recording set-up", "action": "setOpen", "args": [true]}]'`
runs steps through each component's own API. Use it to show the user where something is, or to
check the page's state, never to act for them without being asked.
`record.py --ui show "Camera" "Turn your camera on here"` opens whichever menu holds a
control and rings it with a note (show me where); the user presses it. Every prompt ends with the
user's **setup** when they sent it (shared, recording, camera, read aloud, focus, what's on the
Canvas and its control values): fit your answer to it.

**A two-way Canvas.** OpenUI pages can hold real controls: `Slider`, `Switch`, `Choice`, a live
`Sample` whose CSS follows them, and `SendValues`. Use them when the user is tuning something
(sizes, colours, timing). Read their values with `--ui snapshot` (or from the setup line), and move
one with `--ui act '[{"ref": "Corner radius", "action": "setValue", "args": [[24]]}]'` to show a
suggestion while they watch.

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

**OpenUI pages (fastest).** For option boards, plans, wireframes and comparisons, write
OpenUI Lang instead of HTML: a file ending in `.oui`, one statement per line, using the Show &
Tell components (Board, Grid, Option, Pick, Recommendation, Window, Pane, Block, Ring, Plan, Code,
Html…). `references/openui.md` has every component and its arguments: read it before the first
one. Give pages some color: `Board(title, subtitle, children, theme)` takes a theme that suits the
topic (`ember` for warm or urgent, `ocean` for data and calm, `orchid` for ideas, `rose`, `sun`,
`mint`; lime is the default), and `"spectrum"` gives each lettered option card its own accent so
sets of options are easy to tell apart. One Option can ask for its own with its last argument. Write `root = Board(...)` first, show it with `--canvas FILE.oui` straight away, then append
statements; they render natively in the stage as each line lands, and later edits apply in place.
Use an HTML page (below) when the layout is truly free-form.
**Start from a template** in `references/templates/` (options, wireframes, plan, compare,
tradeoffs, explain): copy it, replace the CAPS placeholders, and stream it. Vary the shape:
numbers as Stat, trade-offs as Matrix, processes as Flow, changes as Compare.

**Games and other keyboard pages.** A Canvas page that uses the keyboard (a game, a tool with
shortcuts) must include `<meta name="show-and-tell:keys">` and load `/kit.js`: the recorder then hands
Space, the arrows and the letter keys to the page even when the recorder has focus, so playing never starts a
clip (⌥Space still records). Bundle any library into the page itself (an inline `<script>`): the
Canvas sandbox can't load a second file as a module.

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

**Write like a person (humanizer).** Everything the user reads or hears goes through the humanizer
skill (`~/.claude/skills/humanizer/SKILL.md`, read it once per session): replies, `--status` lines,
narration (`voice`, `intro`, `outro`), and the copy on Canvas pages. Lead with the answer, keep names,
numbers and next steps, and drop its tells: not-X-but-Y contrasts, one-line closers ("That's the real
win"), staged openers ("Here's the thing"), forced triads, dashes as connectors, bold on every noun,
stock words ("seamless", "robust", "delve") and chatbot residue ("Great question!", "Want me to…?" when
it isn't a real question). Check privately; don't mention the skill in replies. If it isn't installed,
follow these points anyway.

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
