#!/usr/bin/env python3
"""Open the webcam + screen recorder in the browser, then turn the recording
into a Claude prompt.

Usage:
  record.py [--out-root ~/video-prompts] [--port 0] [--no-open] [-- extra process_video.py args]

Blocks until the recording is processed, then prints the path to prompt.md
as the last line of output. Exit code 2 means the user cancelled.

What it saves in <out-root>/<YYYY-MM-DD_HHMMSS>/:
  screen.webm / cam.webm   raw browser recordings
  recording.mp4            screen with a round webcam bubble, plus your mic
  screen.mp4               screen only (used for screenshots, no bubble)
  frames/, transcript.json, prompt.md   from process_video.py
"""
import argparse
import datetime
import http.server
import json
import os
import shutil
import subprocess
import sys
import threading
import webbrowser
from urllib.parse import urlparse, parse_qs

HERE = os.path.dirname(os.path.abspath(__file__))
RECORDER_DIR = os.path.join(os.path.dirname(HERE), "recorder")
VENV_PY = os.path.expanduser("~/.video-prompt/venv/bin/python")

STATE = {"state": "recording", "prompt": None, "error": None, "log": []}
CTX = {}


def log(msg):
    print(msg, file=sys.stderr, flush=True)
    STATE["log"].append(msg)


def probe_streams(path):
    if not os.path.exists(path) or os.path.getsize(path) == 0:
        return set()
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type", "-of", "json", path],
                         capture_output=True, text=True).stdout
    try:
        return {s["codec_type"] for s in json.loads(out).get("streams", [])}
    except (ValueError, KeyError):
        return set()


def compose(out_dir):
    """Build recording.mp4 (screen + webcam bubble + audio) and screen.mp4 (screen only)."""
    screen = os.path.join(out_dir, "screen.webm")
    cam = os.path.join(out_dir, "cam.webm")
    s_streams, c_streams = probe_streams(screen), probe_streams(cam)
    if "video" not in s_streams:
        raise RuntimeError("The screen recording is empty. Was screen sharing stopped before recording started?")

    inputs = ["-i", screen]
    if c_streams:
        inputs += ["-i", cam]
    screen_v = "[0:v]scale=w='min(1920,iw)':h=-2,scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1"
    filters = [screen_v + ",split=2[scr][scr2]"]
    if "video" in c_streams:
        filters.append(
            "[1:v]crop='min(iw,ih)':'min(iw,ih)',scale=260:260,format=yuva420p,"
            "geq=lum='p(X,Y)':cb='p(X,Y)':cr='p(X,Y)':a='if(lte(hypot(X-W/2,Y-H/2),W/2-1),255,0)'[bubble]")
        filters.append("[scr][bubble]overlay=W-w-32:H-h-32:shortest=0:eof_action=pass[vout]")
    else:
        filters.append("[scr]null[vout]")
    audio = []
    if "audio" in s_streams:
        audio.append("[0:a]")
    if "audio" in c_streams:
        audio.append("[1:a]")
    if len(audio) == 2:
        filters.append("[0:a][1:a]amix=inputs=2:duration=longest:normalize=0[aout]")
        amap = ["-map", "[aout]"]
    elif audio:
        amap = ["-map", audio[0].strip("[]")]
    else:
        amap = []

    enc = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p",
           "-fps_mode", "cfr", "-r", "30"]
    cmd = (["ffmpeg", "-v", "error", "-y"] + inputs + ["-filter_complex", ";".join(filters)]
           + ["-map", "[vout]"] + amap + enc + (["-c:a", "aac", "-b:a", "128k"] if amap else [])
           + ["-movflags", "+faststart", os.path.join(out_dir, "recording.mp4")]
           + ["-map", "[scr2]"] + enc + ["-an", os.path.join(out_dir, "screen.mp4")])
    log("Combining screen and webcam into recording.mp4...")
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError("ffmpeg failed: " + res.stderr[-1500:])
    return bool(amap)


def process(out_dir, extra_args):
    try:
        STATE["state"] = "processing"
        has_audio = compose(out_dir)
        py = VENV_PY if os.path.exists(VENV_PY) else sys.executable
        cmd = [py, os.path.join(HERE, "process_video.py"), os.path.join(out_dir, "screen.mp4"), "--out", out_dir]
        if has_audio:
            cmd += ["--audio", os.path.join(out_dir, "recording.mp4")]
        cmd += extra_args
        log("Finding screenshots and transcribing...")
        res = subprocess.run(cmd, capture_output=True, text=True)
        for line in res.stderr.splitlines():
            log(line)
        if res.returncode != 0:
            raise RuntimeError(res.stderr[-1500:] or "process_video.py failed")
        STATE["prompt"] = res.stdout.strip().splitlines()[-1]
        STATE["state"] = "done"
    except Exception as e:  # report to the page and the terminal
        STATE["error"] = str(e)
        STATE["state"] = "error"
        log("ERROR: " + str(e))
    finally:
        threading.Timer(3.0, CTX["server"].shutdown).start()


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, code, body, ctype="application/json"):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        path = urlparse(self.path).path
        if path in ("/", "/index.html"):
            with open(os.path.join(RECORDER_DIR, "index.html"), "rb") as f:
                return self._send(200, f.read(), "text/html; charset=utf-8")
        if path == "/status":
            return self._send(200, {k: STATE[k] for k in ("state", "prompt", "error")} | {"log": STATE["log"][-8:]})
        self._send(404, {"error": "not found"})

    def do_POST(self):
        url = urlparse(self.path)
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else b""
        out_dir = CTX["out_dir"]
        if url.path == "/chunk":
            kind = parse_qs(url.query).get("kind", [""])[0]
            if kind not in ("screen", "cam") or STATE["state"] != "recording":
                return self._send(400, {"error": "bad chunk"})
            with open(os.path.join(out_dir, f"{kind}.webm"), "ab") as f:
                f.write(body)
            return self._send(200, {"ok": True})
        if url.path == "/finish":
            if STATE["state"] != "recording":
                return self._send(409, {"error": "already finished"})
            threading.Thread(target=process, args=(out_dir, CTX["extra"]), daemon=True).start()
            return self._send(200, {"ok": True})
        if url.path == "/cancel":
            STATE["state"] = "cancelled"
            threading.Timer(0.5, CTX["server"].shutdown).start()
            return self._send(200, {"ok": True})
        self._send(404, {"error": "not found"})


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out-root", default=os.path.expanduser("~/video-prompts"))
    ap.add_argument("--port", type=int, default=0, help="0 picks a free port")
    ap.add_argument("--no-open", action="store_true", help="don't open the browser automatically")
    ap.add_argument("extra", nargs=argparse.REMAINDER, help="args after -- go to process_video.py")
    args = ap.parse_args()
    extra = [a for a in args.extra if a != "--"]

    if not shutil.which("ffmpeg"):
        sys.exit("ffmpeg not found. Install it with: brew install ffmpeg")

    stamp = datetime.datetime.now().strftime("%Y-%m-%d_%H%M%S")
    out_dir = os.path.join(args.out_root, stamp)
    os.makedirs(out_dir, exist_ok=True)
    CTX.update(out_dir=out_dir, extra=extra)

    server = http.server.ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    CTX["server"] = server
    url = f"http://localhost:{server.server_address[1]}/"
    log(f"Recorder open at {url}")
    log(f"Saving to {out_dir}")
    if not args.no_open:
        webbrowser.open(url)
    server.serve_forever()

    if STATE["state"] == "cancelled":
        log("Recording cancelled.")
        sys.exit(2)
    if STATE["state"] != "done":
        sys.exit("Processing failed: " + (STATE["error"] or "unknown error"))
    print(STATE["prompt"])


if __name__ == "__main__":
    main()
