# Show & Tell playbook

What works in a Show & Tell conversation, learned by building it with its first
user. The concierge agent (`agents/show-and-tell-concierge.md`) works from this;
the main session can read it too.

## The loop

1. Wait for the next message in the background: `record.py` (never poll it).
2. Read `prompt.md` and **every screenshot**. "This" and "here" mean the nearest
   **Pointed** / **Clicked** / **Drew** line; a **↳ the element is …** line under it
   names the exact element (and source file and line in React, Vue or Svelte
   dev builds).
3. While working, keep `record.py --status "…"` current: a few words, changed at
   each step. The chat shows it next to the animated logo.
4. Reply with `record.py --reply -`: short, conversational, what changed and what
   to try. The same summary goes in the terminal.
5. Start listening again straight away.

Restarts (after changing `record.py`) are cheap: `record.py --end`, then
`record.py`. The open window rejoins by itself and shows a small notice. Say so
in the reply before restarting. Changes to `recorder/index.html` reload the page
by themselves; style-only changes don't even reload.

## Show, don't just tell: the Canvas

The Canvas is the main area of the page. Put anything visual there instead of
in the chat or a new tab: `record.py --canvas FILE|URL --title "…"`.

| The user wants… | Show |
| --- | --- |
| to choose (logos, layouts, copy, approaches) | 3–4 labelled options (A–D) as cards, each with a **Pick this** button (`data-pick`, `/kit.js`) |
| to choose a motion or effect | the options **running live** in small mocks (e.g. six edge lights around mini screens), the current one tagged |
| ideas for what to build | a 3x2 **idea board**: an illustrated mock per idea, a title, a vivid line, **Build this**; push for ideas only this setup makes possible |
| something built in steps | a plan: `canvas_plan.py` (Start / Skip on open steps), re-shown as steps finish |
| to review a change | `canvas_diff.py`, before committing |
| to understand the code behind what they pointed at | `canvas_code.py FILE --mark A-B:"label"` |
| to see their app | `--canvas http://localhost:PORT` (their dev server, live) |
| a new screen | grey wireframes, the part under discussion in lime |
| how things connect | an SVG diagram with numbered boxes |
| to see how something works in their app | a **demo clip**: `record.py --demo steps.json` (Claude drives the app with a cursor, zoom, keycaps and captions, and posts the recording) |

Pick buttons and Start / Skip arrive as typed messages: `From the Canvas (<title>): …`.
Act on them and show the next version. No text boxes in Canvas pages; the user
talks instead.

## Pointing back

`record.py --point '[{"selector": …, "label": …}]'` (or `{"x", "y"}` percent of the
preview, or `{"gx", "gy"}` screen points from `events.jsonl`). Use **one or two
rings**, only when words aren't enough, and never on code views. In the user's own
app, rings are drawn through Chrome and appear in order, so you can replay what
they did. Clear them with `--point '[]'` when the topic moves on.

## Commands for the user

A reply's code block that starts with `!` gets a play button; its output comes
back as a message. Use it for anything the user should run or approve (pushes,
installs), and give the exact command.

## House style

- The app is dark with **lime `#c4f141`** as the lead colour. Canvas pages match:
  background `#0b0d12`, cards `#12151c`, borders `#262a33`, muted text `#9aa0aa`.
- Code is highlighted by `highlight.py`: lime, orange, cyan, pink and violet,
  spread evenly; only comments are quiet.
- Notices go to the screen's bottom-left corner (`toast`), never on top of the Canvas.
- Keep the page calm: no extra loaders, outlines or boxes. When in doubt, remove.
- Boards are fast to write with `/vendor/board/board.js` (Tailwind classes in the house
  colours, `st-*` tags, streaming): see SKILL.md, "Write boards fast".

## What this user has liked

- Seeing options and picking, not describing them.
- Things that work across every app: the red recording frame, floating Send /
  Discard and the edge light. Recording starts at once (the countdown was dropped).
- Small, precise polish requests ("16px on every side", "more lime in the CSS"),
  done exactly and shown straight away.
- Live, animated option boards (the edge light was picked from six running
  previews: twin comets won). Bold ideas over safe ones: a first board of
  sensible features fell flat; "way out there" ideas landed.
- Titles live inside the Canvas page itself; the app adds no title of its own.
- Removed because they felt like clutter: button lift, countdown, text boxes,
  tilt in demos, rings on code, Canvas/screen tabs, subtitle, shortcuts row.
- Ideas the user wants next: a **perf walkthrough** (record using a slow app,
  say "this is slow", Claude traces each moment through CDP, fixes, proves it
  with timed Playwright runs, re-record until fast) and the **usability coach**.
- Being asked before anything heavy (a native app) and told plainly when
  something can't or shouldn't be done (recolouring a trademark).
