#!/usr/bin/env python3
"""The follow camera for demo takes. Three levels of attention:

  * idle (nothing moving for a while): the full screen
  * the pointer is moving: a gentle zoom (1.3x) that follows it, so viewers can follow its journey
    without the frame lurching
  * a click or typing: a close zoom (1.9x) on that spot, then it relaxes back to following

  follow.py VIDEO EVENTS.jsonl T0 OUT.mp4

EVENTS.jsonl is the overlay's --track output: move / click / key with x, y as fractions of the screen
and t as epoch seconds; T0 is the epoch time the video started. The camera is simulated frame by frame
with smoothing (so it eases rather than jumps), sampled into keyframes, and rendered with ffmpeg's
zoompan. With no events, the video is copied unchanged.
"""
import argparse
import json
import shutil
import subprocess

FPS = 30
Z_IDLE, Z_MOVE, Z_ACT = 1.0, 1.3, 1.9
MOVE_HOLD = 1.6      # keep following this long after the pointer last moved
ACT_HOLD = 1.4       # stay close this long after a click or keystroke
IDLE_AFTER = 2.5     # back to the full screen after this long with nothing happening
TAU_ZOOM = 0.55      # smoothing (seconds): bigger is calmer
TAU_PAN = 0.40
KEYS_PER_SEC = 4     # keyframes for the render (the path is smooth, so this is plenty)


def load(events_path, t0, duration):
    try:
        with open(events_path) as f:
            evs = [json.loads(l) for l in f if l.strip()]
    except (OSError, ValueError):
        return []
    out = []
    for ev in evs:
        t = ev.get("t", 0) - t0
        if ev.get("type") in ("move", "click", "key", "dwell") and "x" in ev and 0 <= t <= duration:
            out.append((t, ev["type"], float(ev["x"]), float(ev["y"])))
    return sorted(out)


def simulate(evs, duration):
    """[(t, zoom, cx, cy)] per frame. Targets come from the events; the camera eases toward them."""
    frames = int(duration * FPS)
    path, i = [], 0
    last_move = last_act = -1e9
    px, py = 0.5, 0.5          # where the pointer is
    z, cx, cy = Z_IDLE, 0.5, 0.5
    dt = 1 / FPS
    a_zoom, a_pan = dt / (TAU_ZOOM + dt), dt / (TAU_PAN + dt)
    for f in range(frames):
        t = f * dt
        while i < len(evs) and evs[i][0] <= t:
            _, kind, px, py = evs[i]
            if kind in ("click", "key"):
                last_act = evs[i][0]
            if kind in ("move", "click", "key"):
                last_move = evs[i][0]
            i += 1
        if t - last_act < ACT_HOLD:
            zt = Z_ACT
        elif t - max(last_move, last_act) < IDLE_AFTER:
            zt = Z_MOVE  # following, plus a beat of stillness before letting go
        else:
            zt = Z_IDLE
        # aim at the pointer; as the camera zooms out, the centre drifts home to the middle
        w = min(1, (z - 1) / (Z_MOVE - 1))
        tx, ty = 0.5 + (px - 0.5) * w, 0.5 + (py - 0.5) * w
        z += (zt - z) * a_zoom
        cx += (tx - cx) * a_pan
        cy += (ty - cy) * a_pan
        half = 0.5 / z  # keep the view inside the frame
        cx, cy = min(max(cx, half), 1 - half), min(max(cy, half), 1 - half)
        path.append((t, z, cx, cy))
    return path


def keyframes(path):
    step = max(1, FPS // KEYS_PER_SEC)
    keys = path[::step]
    if keys[-1] is not path[-1]:
        keys.append(path[-1])
    return keys


def expr(keys, k):
    """Linear interpolation between keyframes, written as a start value plus ramps."""
    out = [f"{keys[0][k]:.4f}"]
    for (t0, *a), (t1, *b) in zip(keys, keys[1:]):
        d = b[k - 1] - a[k - 1]
        if abs(d) > 1e-4:
            out.append(f"{d:+.4f}*clip((it-{t0:.3f})/{t1 - t0:.3f},0,1)")
    return "".join(out)


def probe(video):
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                          "stream=width,height:format=duration", "-of", "json", video],
                         capture_output=True, text=True, check=True).stdout
    j = json.loads(out)
    return j["streams"][0]["width"], j["streams"][0]["height"], float(j["format"]["duration"])


def run(video, events_path, t0, out):
    w, h, duration = probe(video)
    evs = load(events_path, t0, duration)
    if not evs:
        shutil.copyfile(video, out)
        return 0
    keys = keyframes(simulate(evs, duration))
    z, cx, cy = expr(keys, 1), expr(keys, 2), expr(keys, 3)
    x = f"({cx})*iw-iw/zoom/2"
    y = f"({cy})*ih-ih/zoom/2"
    # Long expressions go in a script file (no shell or option-length limits).
    script = out + ".filter"
    with open(script, "w") as f:
        f.write(f"scale={w * 2}:{h * 2}:flags=lanczos,"
                f"zoompan=z='{z}':x='{x}':y='{y}':d=1:s={w}x{h}:fps={FPS},setsar=1")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", video, "-/filter:v", script,
                    "-map", "0:v", "-map", "0:a?", "-c:v", "libx264", "-preset", "veryfast", "-crf", "21",
                    "-pix_fmt", "yuv420p", "-c:a", "copy", "-movflags", "+faststart", out],
                   check=True, capture_output=True, text=True)
    return len(keys)


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("video"); ap.add_argument("events"); ap.add_argument("t0", type=float); ap.add_argument("out")
    a = ap.parse_args()
    print(run(a.video, a.events, a.t0, a.out), "keyframes")
