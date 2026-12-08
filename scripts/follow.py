#!/usr/bin/env python3
"""The follow camera for demo takes: zoom in smoothly where you click or type, hold while you keep
going, and ease back out to the full screen. Pointer rests don't count: only real actions.

  follow.py VIDEO EVENTS.jsonl T0 OUT.mp4 [--zoom 1.6]

EVENTS.jsonl is the overlay's --track output (click / key with x, y as fractions of the screen and
t as epoch seconds); T0 is the epoch time the video started. Nearby events are merged into one
"shot", so the camera doesn't bounce. With no events, the video is copied unchanged.
"""
import argparse
import json
import shutil
import subprocess

EASE_IN, HOLD, EASE_OUT = 0.5, 1.8, 0.7   # seconds
MERGE = 1.2                                # events closer than this (after a shot ends) join it


PAN = 0.55   # seconds to glide from one action to the next while zoomed in


def actions(events, t0, duration):
    """[(t, x, y)] for clicks and typing, in video seconds, x/y as fractions of the screen."""
    out = []
    for ev in sorted(events, key=lambda e: e["t"]):
        t = ev["t"] - t0
        if ev.get("type") in ("click", "key") and 0 <= t <= duration and "x" in ev:
            out.append((t, ev["x"], ev["y"]))
    return out


def shots(acts, duration):
    """Zoomed stretches [(start, end)]: one per action, merged when they come close together."""
    out = []
    for t, _, _ in acts:
        start, end = max(0.0, t - 0.15), min(duration, t + EASE_IN + HOLD + EASE_OUT)
        if out and start <= out[-1][1] + MERGE - EASE_OUT:
            out[-1] = (out[-1][0], end)
        else:
            out.append((start, end))
    return out


def ease(expr):
    """Smoothstep of a 0..1 expression, for gentle starts and stops."""
    return f"(({expr})*({expr})*(3-2*({expr})))"


def build(acts, shots_, zoom):
    """zoompan expressions. Zoom rises and falls with each shot; the centre glides from action to
    action (a sum of eased steps), so the camera pans smoothly between clicks while zoomed in."""
    if not shots_:
        return "1", "0", "0"
    env = []
    for s, e in shots_:
        up = f"clip((it-{s:.3f})/{EASE_IN},0,1)"
        down = f"clip(({e:.3f}-it)/{EASE_OUT},0,1)"
        env.append(f"between(it,{s:.3f},{e:.3f})*{ease(up)}*{ease(down)}")
    z = f"1+{zoom - 1:.3f}*({'+'.join(env)})"

    def glide(k):
        first = acts[0][k]
        steps = []
        for (t, *p), (_, *q) in zip(acts[1:], acts[:-1]):
            d = p[k - 1] - q[k - 1]
            if abs(d) > 1e-4:
                steps.append(f"{d:+.4f}*{ease(f'clip((it-{t - 0.15:.3f})/{PAN},0,1)')}")
        return f"({first:.4f}{''.join(steps)})"
    cx, cy = glide(1), glide(2)
    x = f"clip({cx}*iw-iw/zoom/2,0,iw-iw/zoom)"
    y = f"clip({cy}*ih-ih/zoom/2,0,ih-ih/zoom)"
    return z, x, y


def probe(video):
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                          "stream=width,height:format=duration", "-of", "json", video],
                         capture_output=True, text=True, check=True).stdout
    j = json.loads(out)
    return j["streams"][0]["width"], j["streams"][0]["height"], float(j["format"]["duration"])


def run(video, events_path, t0, out, zoom=1.6):
    w, h, duration = probe(video)
    try:
        with open(events_path) as f:
            events = [json.loads(l) for l in f if l.strip()]
    except (OSError, ValueError):
        events = []
    acts = actions(events, t0, duration)
    s = shots(acts, duration)
    if not s:
        shutil.copyfile(video, out)
        return 0
    z, x, y = build(acts, s, zoom)
    # Upscale 2x first so zoompan's whole-pixel steps don't make the pan judder, then back down.
    vf = (f"scale={w * 2}:{h * 2}:flags=lanczos,zoompan=z='{z}':x='{x}':y='{y}':d=1:s={w}x{h}:fps=30,"
          f"setsar=1")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", video, "-vf", vf, "-map", "0:v", "-map", "0:a?",
                    "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p",
                    "-c:a", "copy", "-movflags", "+faststart", out], check=True, capture_output=True, text=True)
    return len(s)


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("video"); ap.add_argument("events"); ap.add_argument("t0", type=float); ap.add_argument("out")
    ap.add_argument("--zoom", type=float, default=1.6)
    a = ap.parse_args()
    print(run(a.video, a.events, a.t0, a.out, a.zoom), "shots")
