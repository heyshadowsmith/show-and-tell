#!/usr/bin/env python3
"""Turn a screen recording into a Claude Code prompt.

Takes any video file (.mp4, .mov, .webm), saves a screenshot each time the
screen changes and settles, transcribes the audio with Whisper, and writes
prompt.md that interleaves the transcript with the screenshots by time.

Usage:
  process_video.py VIDEO [--out DIR] [--audio FILE] [--mask x,y,w,h]
                         [--threshold 0.02] [--model base] [--no-transcript]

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


def write_prompt(out_dir, source, duration, frames, segments, transcript_note):
    lines = [
        "# Video prompt",
        "",
        f"Source: `{source}`  ",
        f"Length: {fmt_ts(duration)} · {len(frames)} screenshots · {len(segments)} transcript segments",
        "",
        "This is a screen recording turned into text and images. Each section below is one",
        "screenshot, taken when the screen changed, followed by what was said while that",
        "screen was showing. Read every screenshot before answering.",
        "",
    ]
    if transcript_note:
        lines += [f"> {transcript_note}", ""]
    lines += ["## Timeline", ""]

    seg_i = 0
    # Speech before the first screenshot goes with the first screenshot.
    for i, fr in enumerate(frames):
        end = frames[i + 1]["time"] if i + 1 < len(frames) else float("inf")
        abs_path = os.path.join(out_dir, fr["file"])
        lines += [f"### [{fr['timestamp']}] Screenshot {fr['index']}", "", f"![Screenshot {fr['index']}]({fr['file']})  ",
                  f"`{abs_path}`", ""]
        said = []
        while seg_i < len(segments) and (segments[seg_i]["start"] < end):
            s = segments[seg_i]
            said.append(f"> [{fmt_ts(s['start'])}] {s['text']}")
            seg_i += 1
        lines += (said if said else ["_(nothing said)_"]) + [""]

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
    ap.add_argument("--model", default=os.environ.get("VIDEO_PROMPT_MODEL", "base"),
                    help="Whisper model: tiny, base, small, medium, large-v3 (default base)")
    ap.add_argument("--language", help="force a language code, e.g. en")
    ap.add_argument("--no-transcript", action="store_true")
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

    prompt = write_prompt(out_dir, video, duration, frames, segments, note)
    print(prompt)


if __name__ == "__main__":
    main()
