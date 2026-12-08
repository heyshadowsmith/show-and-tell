# Output format

`process_video.py` writes these into its output folder:

| File | What it is |
|---|---|
| `prompt.md` | The prompt: a timeline of screenshots with what was said, then the full transcript |
| `frames/NNNN_MMmSSs.jpg` | Screenshots, max 1600 px wide, named by index and time |
| `frames.json` | `[{index, time, timestamp, file}]` for each screenshot |
| `transcript.json` | `{language, segments: [{start, end, text}]}` (seconds) |

`record.py` also keeps, in `~/video-prompts/<date_time>/`:

| File | What it is |
|---|---|
| `screen.webm`, `cam.webm` | Raw browser recordings (screen, and webcam + mic) |
| `recording.mp4` | Screen with a round webcam bubble in the bottom right, plus audio. It's the one to share with people. |
| `screen.mp4` | Screen only, used for screenshots so the webcam doesn't trigger extra ones |

## How screenshots are chosen

The video is sampled at 2 frames per second, at 320x180 in greyscale. A new
screenshot is taken when more than `--threshold` of the pixels differ from the
last screenshot **and** the screen has stopped moving. That way a scroll or page
load is captured once it finishes, not halfway through. If the screen keeps
moving for 3 seconds (a video or animation), a frame is taken anyway. A moving
cursor or blinking caret is too small to count. The first frame and the final
state of the screen are always included.

## Timeline grouping

Each transcript segment goes under the last screenshot taken before the segment
started. Speech before the first change goes under screenshot 1.
