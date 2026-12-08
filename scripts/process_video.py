#!/usr/bin/env python3
"""Turn a screen recording into a Claude Code prompt.

Takes any video file (.mp4, .mov, .webm), saves a screenshot each time the
screen changes and settles, transcribes the audio with Whisper, and writes
prompt.md that interleaves the transcript with the screenshots by time.

Usage:
  process_video.py VIDEO [--out DIR] [--audio FILE] [--mask x,y,w,h]
                         [--threshold 0.02] [--model base] [--no-transcript]
                         [--events events.jsonl --t0 EPOCH]

--events takes the overlay's clicks, pointing and drawings (record.py passes
it): each one gets its own screenshot and a line in the timeline saying where
on that screenshot it happened.

Output (in --out, default: <video name>_prompt/ next to the video):
  frames/NNNN_MMmSSs.jpg   screenshots
  frames.json              screenshot list with timestamps
  transcript.json          Whisper segments (start, end, text)
  prompt.md                the prompt to give Claude
"""
import argparse
import json
import os
import shutil
import subprocess
import sys

import numpy as np

SAMPLE_FPS = 2          # how often we look at the screen
SAMPLE_W, SAMPLE_H = 320, 180
PIXEL_DELTA = 24        # grey-level change that counts as "this pixel changed"
SETTLE_DELTA = 0.002    # fraction of pixels changing between samples that still counts as "settled"
MAX_WAIT_S = 3.0        # keep a frame anyway if the screen never settles (video, animation)


def run(cmd, **kw):
    return subprocess.run(cmd, check=True, **kw)


def probe(path):
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height",
         "-of", "json", path], capture_output=True, text=True, check=True).stdout
    info = json.loads(out)
    streams = info.get("streams", [])
    video = next((s for s in streams if s.get("codec_type") == "video"), None)
    has_audio = any(s.get("codec_type") == "audio" for s in streams)
    duration = float(info.get("format", {}).get("duration") or 0)
    if not duration:
        # MediaRecorder .webm files often have no duration header; decode to find it.
        res = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-map", "0:v:0", "-c", "copy", "-f", "null", "-",
                              "-progress", "pipe:1"], capture_output=True, text=True)
        for line in res.stdout.splitlines():
            if line.startswith("out_time_us="):
                try:
                    duration = max(duration, int(line.split("=")[1]) / 1e6)
                except ValueError:
                    pass
    if video is None:
        sys.exit(f"No video stream in {path}")
    return video, has_audio, duration


def sample_frames(path):
    """Yield (time_s, grey frame as uint8 array) at SAMPLE_FPS."""
    proc = subprocess.Popen(
        ["ffmpeg", "-v", "error", "-i", path, "-an",
         "-vf", f"fps={SAMPLE_FPS},scale={SAMPLE_W}:{SAMPLE_H}:flags=area,format=gray",
         "-f", "rawvideo", "-"], stdout=subprocess.PIPE)
    size = SAMPLE_W * SAMPLE_H
    i = 0
    while True:
        buf = proc.stdout.read(size)
        if len(buf) < size:
            break
        yield i / SAMPLE_FPS, np.frombuffer(buf, dtype=np.uint8).reshape(SAMPLE_H, SAMPLE_W)
        i += 1
    proc.wait()


def changed_fraction(a, b, mask):
    diff = np.abs(a.astype(np.int16) - b.astype(np.int16)) > PIXEL_DELTA
    if mask is not None:
        diff &= mask
        return diff.sum() / mask.sum()
    return diff.mean()


def build_mask(spec):
    """spec 'x,y,w,h' as fractions of the frame to IGNORE (e.g. a webcam bubble)."""
    if not spec:
        return None
    x, y, w, h = (float(v) for v in spec.split(","))
    mask = np.ones((SAMPLE_H, SAMPLE_W), dtype=bool)
    mask[int(y * SAMPLE_H):int((y + h) * SAMPLE_H), int(x * SAMPLE_W):int((x + w) * SAMPLE_W)] = False
    return mask


def detect_changes(path, threshold, mask):
    """Return timestamps where the screen changed and then settled.

    A frame is kept when more than `threshold` of its pixels differ from the
    last kept frame AND the screen has stopped moving (so we capture the end
    of a scroll or page load, not the middle of it).
    """
    kept = []
    last_kept = prev = None
    pending_since = None
    last_t = 0.0
    for t, frame in sample_frames(path):
        last_t = t
        if last_kept is None:
            kept.append(t)
            last_kept = prev = frame
            continue
        moving = changed_fraction(frame, prev, mask) > SETTLE_DELTA
        differs = changed_fraction(frame, last_kept, mask) > threshold
        if differs:
            if pending_since is None:
                pending_since = t
            if not moving or t - pending_since >= MAX_WAIT_S:
                kept.append(t)
                last_kept = frame
                pending_since = None
        else:
            pending_since = None
        prev = frame
    # Make sure the final state of the screen is included.
    if pending_since is not None and (not kept or last_t > kept[-1]):
        kept.append(last_t)
    return kept


EVENT_SHOT_DELAY = {"click": 0.25, "dwell": 0.35, "draw": 0.1}  # when the overlay's mark is clearly visible


def load_events(path, t0, duration):
    """Overlay events with t in seconds from the start of the video."""
    events = []
    with open(path) as f:
        for line in f:
            try:
                ev = json.loads(line)
                ev["t"] = float(ev["t"]) - t0
            except (ValueError, KeyError, TypeError):
                continue
            # Drop the click on "Send to Claude" at the very end, and anything outside the video.
            if 0 <= ev["t"] <= duration - 0.6:
                events.append(ev)
    return sorted(events, key=lambda e: e["t"])


def merge_times(change_times, events, duration):
    """Screenshot times: one per event, plus the screen-change ones that aren't right next to an event."""
    shots = [(min(e["t"] + EVENT_SHOT_DELAY.get(e["type"], 0.2), max(0.0, duration - 0.1)), True) for e in events]
    shots += [(t, False) for t in change_times]
    shots.sort()
    kept = []
    for t, is_event in shots:
        if kept and t - kept[-1][0] < 0.6:
            if is_event and not kept[-1][1]:
                kept[-1] = (t, True)  # an event screenshot beats a nearby change screenshot
            continue
        kept.append((t, is_event))
    return [t for t, _ in kept]


def describe(ev, w, h):
    px = lambda fx, fy: f"({round(fx * w)}, {round(fy * h)})"
    if ev["type"] == "click":
        what = "Right-clicked" if ev.get("button") == "right" else "Clicked"
        return f"**{what}** at {px(ev['x'], ev['y'])} (ripple on the screenshot)"
    if ev["type"] == "dwell":
        return f"**Pointed** at {px(ev['x'], ev['y'])} (held the pointer still; ring on the screenshot)"
    if ev["type"] == "draw":
        n = ev.get("strokes", 1)
        return (f"**Drew on the screen** ({n} stroke{'s' if n != 1 else ''}) in the box "
                f"{px(ev['x'], ev['y'])} to {px(ev['x2'], ev['y2'])}; the drawing is visible on the screenshot")
    return ev["type"]


def describe_element(el):
    """'Point at code, not pixels': the element under the pointer in the Canvas, from the recorder's Chrome."""
    bits = [f"`{el.get('selector') or el.get('tag')}`"]
    if el.get("text"):
        bits.append(f"“{el['text']}”")
    if el.get("source"):
        bits.append(f"source `{el['source']}`")
    st = el.get("styles") or {}
    bits.append(f"{el.get('size', '')}, font {st.get('font', '')}, padding {st.get('padding', '')}")
    return "the element is " + " · ".join(b for b in bits if b.strip()) + f" on {el.get('page', '')}"


def fmt_ts(t):
    t = int(round(t))
    h, rem = divmod(t, 3600)
    m, s = divmod(rem, 60)
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m:02d}:{s:02d}"


def extract_frames(path, times, frames_dir, max_width):
    os.makedirs(frames_dir, exist_ok=True)
    frames = []
    for n, t in enumerate(times, 1):
        mm, ss = divmod(int(round(t)), 60)
        name = f"{n:04d}_{mm:02d}m{ss:02d}s.jpg"
        out = os.path.join(frames_dir, name)
        run(["ffmpeg", "-v", "error", "-y", "-ss", f"{t:.3f}", "-i", path, "-frames:v", "1",
             "-vf", f"scale='min({max_width},iw)':-2", "-q:v", "3", out])
        if os.path.exists(out):
            frames.append({"index": n, "time": round(t, 2), "timestamp": fmt_ts(t), "file": f"frames/{name}"})
    return frames


def transcribe(audio_source, model_name, language):
    try:
        from faster_whisper import WhisperModel
    except ImportError:
        sys.exit("faster-whisper is not installed. Run scripts/setup.sh first, or pass --no-transcript.")
    print(f"Transcribing with Whisper '{model_name}' (first run downloads the model)...", file=sys.stderr)
    model = WhisperModel(model_name, device="auto", compute_type="int8")
    segments, info = model.transcribe(audio_source, language=language, vad_filter=True)
    out = [{"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip()} for s in segments]
    return out, info.language


def write_prompt(out_dir, source, duration, frames, segments, transcript_note, events=(), shot_size=(0, 0)):
    lines = [
        "# Show & Tell clip",
        "",
        f"Source: `{source}`  ",
        f"Length: {fmt_ts(duration)} · {len(frames)} screenshots · {len(segments)} transcript segments",
        "",
        "This is a screen recording turned into text and images. Each section below is one",
        "screenshot, taken when the screen changed, followed by what was said while that",
        "screen was showing. Read every screenshot before answering.",
        "",
    ]
    if events:
        lines += [f"Pointer lines (**Clicked**, **Pointed**, **Drew**) give pixel positions on the "
                  f"{shot_size[0]}x{shot_size[1]} screenshot they appear under. When the user says \"this\" or "
                  "\"here\", the nearest pointer line usually shows what they meant.", ""]
    if transcript_note:
        lines += [f"> {transcript_note}", ""]
    lines += ["## Timeline", ""]

    seg_i = ev_i = 0
    events = list(events)
    # Speech before the first screenshot goes with the first screenshot.
    for i, fr in enumerate(frames):
        end = frames[i + 1]["time"] if i + 1 < len(frames) else float("inf")
        # An event belongs to the screenshot taken for it, just after it happened.
        ev_end = end - max(EVENT_SHOT_DELAY.values()) - 0.05 if i + 1 < len(frames) else float("inf")
        abs_path = os.path.join(out_dir, fr["file"])
        lines += [f"### [{fr['timestamp']}] Screenshot {fr['index']}", "", f"![Screenshot {fr['index']}]({fr['file']})  ",
                  f"`{abs_path}`", ""]
        said = []
        while seg_i < len(segments) and (segments[seg_i]["start"] < end):
            s = segments[seg_i]
            said.append((s["start"], f"> [{fmt_ts(s['start'])}] {s['text']}"))
            seg_i += 1
        while ev_i < len(events) and events[ev_i]["t"] < ev_end:
            e = events[ev_i]
            said.append((e["t"], f"> [{fmt_ts(e['t'])}] {describe(e, *shot_size)}"))
            if e.get("element"):
                said.append((e["t"], f"> [{fmt_ts(e['t'])}] ↳ {describe_element(e['element'])}"))
            ev_i += 1
        said.sort(key=lambda x: x[0])
        lines += ([text for _, text in said] if said else ["_(nothing said)_"]) + [""]

    if segments:
        lines += ["## Full transcript", ""]
        lines += [f"[{fmt_ts(s['start'])}] {s['text']}" for s in segments]
        lines.append("")
    path = os.path.join(out_dir, "prompt.md")
    with open(path, "w") as f:
        f.write("\n".join(lines))
    return path


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("video")
    ap.add_argument("--out", help="output folder (default: <video>_prompt next to the video)")
    ap.add_argument("--audio", help="take audio from this file instead of the video")
    ap.add_argument("--mask", help="x,y,w,h fractions of the frame to ignore for change detection, "
                                   "e.g. 0.75,0.7,0.25,0.3 for a webcam bubble in the bottom right")
    ap.add_argument("--threshold", type=float, default=0.02,
                    help="fraction of the screen that must change to take a new screenshot (default 0.02). "
                         "Lower = more screenshots.")
    ap.add_argument("--max-width", type=int, default=1600, help="max screenshot width in pixels")
    ap.add_argument("--model", default=os.environ.get("SHOW_AND_TELL_MODEL", "base"),
                    help="Whisper model: tiny, base, small, medium, large-v3 (default base)")
    ap.add_argument("--language", help="force a language code, e.g. en")
    ap.add_argument("--no-transcript", action="store_true")
    ap.add_argument("--events", help="overlay events (JSON lines with t, type, x, y as screen fractions)")
    ap.add_argument("--t0", type=float, help="Unix time the video started, to line up --events")
    args = ap.parse_args()

    for tool in ("ffmpeg", "ffprobe"):
        if not shutil.which(tool):
            sys.exit(f"{tool} not found. Install it with: brew install ffmpeg")

    video = os.path.abspath(args.video)
    base = os.path.splitext(video)[0]
    out_dir = os.path.abspath(args.out or base + "_prompt")
    os.makedirs(out_dir, exist_ok=True)

    vinfo, has_audio, duration = probe(video)
    print(f"Video {vinfo.get('width')}x{vinfo.get('height')}, {fmt_ts(duration)}", file=sys.stderr)

    times = detect_changes(video, args.threshold, build_mask(args.mask))
    events = []
    if args.events and args.t0 and os.path.exists(args.events):
        events = load_events(args.events, args.t0, duration)
        times = merge_times(times, events, duration)
    vw, vh = int(vinfo.get("width") or 0), int(vinfo.get("height") or 0)
    sw = min(args.max_width, vw) if vw else 0
    shot_size = (sw, int(round(vh * sw / vw / 2) * 2) if vw else 0)
    frames = extract_frames(video, times, os.path.join(out_dir, "frames"), args.max_width)
    with open(os.path.join(out_dir, "frames.json"), "w") as f:
        json.dump(frames, f, indent=1)
    print(f"Saved {len(frames)} screenshots", file=sys.stderr)

    segments, note = [], None
    audio_src = args.audio or (video if has_audio else None)
    if args.no_transcript:
        note = "Transcript skipped."
    elif not audio_src:
        note = "The video has no audio track, so there is no transcript."
    else:
        segments, lang = transcribe(audio_src, args.model, args.language)
        with open(os.path.join(out_dir, "transcript.json"), "w") as f:
            json.dump({"language": lang, "segments": segments}, f, indent=1)
        if not segments:
            note = "No speech was detected in the audio."

    prompt = write_prompt(out_dir, video, duration, frames, segments, note, events, shot_size)
    print(prompt)


if __name__ == "__main__":
    main()
