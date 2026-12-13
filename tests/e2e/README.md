# End-to-end tests

Playwright tests that drive the real recorder page in real Google Chrome against the real server
(`scripts/record.py --serve`). They pin down what Show & Tell does, so a rewrite (such as the Vue one)
can be checked against them.

```sh
npm install            # once: Playwright (uses your installed Google Chrome; no browser download)
npm run build          # the Vue app, into recorder/dist
npm run test:e2e      # the whole suite against the built app; ~6 minutes
npm run test:e2e:headed
npm run test:e2e:report
```

Needs Google Chrome, `python3`, `ffmpeg`, and the skill's setup (`bash scripts/setup.sh`: the venv,
whisper.cpp and its model), since clips are really processed and transcribed.

## Isolation

Every test starts its own server, and nothing touches a conversation you have open:

| Setting | What it does |
|---|---|
| `SHOW_AND_TELL_PORT`, `SHOW_AND_TELL_CDP_PORT` | a free port for the server and for Chrome's DevTools |
| `SHOW_AND_TELL_HOME` | its own `session.json`, saved pages and settings (tools still come from `~/.show-and-tell`) |
| `SHOW_AND_TELL_NO_NATIVE` | no native overlay or iPhone bridge: no global hotkeys, no windows |
| `SHOW_AND_TELL_NO_BROWSER` | never opens or relaunches a Chrome window |
| `SHOW_AND_TELL_TEST` | test hooks: `POST /api/test/hotkey` stands in for ⌥Space; `/api/ping` reports relaunches |
| `SHOW_AND_TELL_RECORDER_DIR` | serve a copy of `recorder/` that a test may edit (live-update tests) |

Chrome runs with a fake camera, a fake screen to share, and a fake microphone that plays
`fixtures/speech.wav` ("Make the save button bigger, and move it to the right.") on a loop, so
transcripts and hands-free are tested with real speech. Scratch files go to `tests/e2e/.tmp`, which
is emptied at the start of each run and after each test.

## What's covered

| Spec | Features |
|---|---|
| `api.spec.ts` | the HTTP contract: state, text, claim, reply, status, run (and its guards), Canvas, pointing, clear, saved pages, end |
| `cli.spec.ts` | `record.py` as Claude uses it: the listener (paths, exit code 2), `--reply`, `--status`, `--canvas`, `--point`, `--save`, `--end` |
| `thread.spec.ts` | starter chips, typing, message states, presence, Markdown (tables, code, links; no raw HTML), copy, `!` run blocks, `/cost`, Clear, unread title, tab icon |
| `recording.spec.ts` | share, record (button, Space, ⌥R, ⌥Space), timer, Send sizing, a clip processed into a prompt with screenshots and a transcript (and how fast), Discard, Clear refused mid-clip, ordering, share ending |
| `record-menu.spec.ts` | Record ▾: Screen › Change, the camera switch and source list, hands-free sending by itself, the demo take (and `--end` refusing during it), the Mac camera recorded with a clip |
| `canvas.spec.ts` | pages with assets, images, Pick buttons, feedback boxes, ⌘K inside the Canvas, Preview/Code, live URLs (own origin, clicks never sent), rings by selector and by position |
| `board-kit.spec.ts` | `board.js`: Tailwind in the house colours, the `st-*` tags and their Pick buttons, streaming without reload, live patches, the fade-in, `canvas_check.py` |
| `drawing.spec.ts` | ✏︎ marks on the Canvas matched to elements (with the screenshot and the note), Clear/Done/Esc, ⌘Enter, marks dropped with a new page, the Sketch board |
| `header.spec.ts` | the toolbar's icons and tooltips, Save (the star), the ⌘K switcher (filter, open, remove twice), focus mode |
| `live-update.spec.ts` | the page updating itself: styles in place, other edits reload but never mid-clip |
| `openui.spec.ts` | (Vue) OpenUI pages: native rendering, streaming statement by statement, Pick, edits in place, plan/code/Html, errors |
| `dev-reload.spec.ts` | (Vue) `SHOW_AND_TELL_UI=dev`: the app from Vite's dev server; an edit hot-reloads without dropping the share |
| `latency.spec.ts` | (Vue) push, not poll: reply → page and message → listener in milliseconds, the polling fallback, interim replies, the instant skeleton, drafts while recording |
| `session.spec.ts` | closing ends the conversation, reload keeps it, ending and rejoining a restart, `--demo` playback, `process_video.py` on a file |

Not covered, because they need a real Mac session rather than a browser: the native overlay
(click ripples, dwell pointing, ⌥D drawing on screen, the floating Send/Discard, the busy glow and
its toasts) and the iPhone camera bridge (`camera.swift`), which needs a nearby iPhone.
