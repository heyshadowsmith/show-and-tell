# Output format

`process_video.py` writes these into its output folder:

| File | What it is |
|---|---|
| `prompt.md` | The prompt: a timeline of screenshots with what was said, then the full transcript |
| `frames/NNNN_MMmSSs.jpg` | Screenshots, max 1600 px wide, named by index and time |
| `frames.json` | `[{index, time, timestamp, file}]` for each screenshot |
| `transcript.json` | `{language, segments: [{start, end, text}]}` (seconds) |

`record.py` also keeps, in `~/.show-and-tell/recordings/<date_time>/`:

| File | What it is |
|---|---|
| `screen.webm`, `mic.webm` | Raw browser recordings (screen, and mic) |
| `events.jsonl` | Overlay events: `{t, type: click/dwell/draw, x, y, ...}`, positions as fractions of the screen |
| `recording.mp4` | Screen plus audio, played back in the thread |
| `screen.mp4` | Screen only, used for screenshots |

## How screenshots are chosen

The video is sampled at 2 frames per second, at 320x180 in greyscale. A new
screenshot is taken when more than `--threshold` of the pixels differ from the
last screenshot **and** the screen has stopped moving. That way a scroll or page
load is captured once it finishes, not halfway through. If the screen keeps
moving for 3 seconds (a video or animation), a frame is taken anyway. A moving
cursor or blinking caret is too small to count. The first frame and the final
state of the screen are always included.

## Overlay events (point and ask, drawing)

While a clip records on macOS, `scripts/overlay.swift` (built once into
`~/.show-and-tell/bin/overlay`) puts a transparent, click-through window over
every screen. It draws a ripple on each click, a ring when the pointer is held
still for about a second, and the user's drawings (⌥D on, drag, ⌥D off).
Because they are drawn on the screen, they appear in the recording itself.
It needs no Accessibility permission.

With `--events` and `--t0`, each event gets its own screenshot (just after it,
so the mark is visible), which replaces any change screenshot within 0.6 s.
The timeline gets a line such as `**Clicked** at (812, 430)`, in pixels of the
screenshot it sits under. Positions are only passed on when the whole screen
was shared, because they are measured on the screen, not the shared window.

## Timeline grouping

Each transcript segment goes under the last screenshot taken before the segment
started. Speech before the first change goes under screenshot 1.
