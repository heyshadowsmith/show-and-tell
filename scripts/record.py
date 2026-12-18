#!/usr/bin/env python3
"""A video conversation with Claude Code in the browser.

The recorder page stays open for the whole conversation: the user's messages
are screen clips with voice (or typed text) in a chat thread, and Claude's
replies are posted into the same thread. While a clip records, a small native
overlay (overlay.swift) marks clicks and pointing, lets the user draw on screen
(Option-D), and sends the clip from any app (Option-R).

Usage (Claude Code runs these):
  record.py [--no-open] [-- extra process_video.py args]
      Start the session if needed (opening the page), then wait for the user's
      next message. Prints one prompt.md path per line, oldest first.
      Exit code 2: the user ended the conversation (or closed the page for good).
  record.py --reply "markdown"     Post a reply into the thread ("-" reads stdin).
  record.py --status "text"        Show what you're doing under "Claude is working".
  record.py --end                  End the session and delete its recordings.

Each session lives in <out-root>/<YYYY-MM-DD_HHMMSS>/msg-NN/ and is deleted when
it ends, unless --keep was given when it started. Per clip:
  screen.webm / mic.webm   raw browser recordings
  events.jsonl             clicks, pointing and drawings from the overlay
  recording.mp4            screen plus audio (played back in the thread)
  screen.mp4               screen only (used for screenshots)
  frames/, transcript.json, prompt.md   from process_video.py
"""
import argparse
import base64
import contextlib
import datetime
import glob
import http.server
import json
import mimetypes
mimetypes.add_type("text/plain", ".oui")  # OpenUI Lang pages for the Canvas
import os
import queue
import re
import select
import shutil
import socket
import subprocess
import tempfile
import sys
import threading
import time
import urllib.error
import urllib.request
import webbrowser
import urllib.parse
import wave
from urllib.parse import urlparse, parse_qs

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cdp  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
RECORDER_DIR = os.environ.get("SHOW_AND_TELL_RECORDER_DIR") or os.path.join(os.path.dirname(HERE), "recorder")  # tests serve a copy
# Tools (venv, native helpers, Whisper models) always live in ~/.show-and-tell. A session's state (session.json,
# saved pages, the recorder's Chrome profile) lives in HOME_DIR, which the e2e tests point elsewhere, along with
# the port and the CDP port, so a test server never touches a real conversation. SHOW_AND_TELL_NO_NATIVE skips
# the native overlay and iPhone bridge (no global hotkeys, no windows); SHOW_AND_TELL_TEST adds test-only hooks.
TOOLS_DIR = os.path.expanduser("~/.show-and-tell")
# Inside the Mac app, this folder is the app's runtime: Python with its packages in python/, and ffmpeg,
# ffprobe, whisper-server and the Swift helpers, already built, in bin/ (scripts/build_dmg.sh). Then nothing
# comes from Homebrew, the venv or swiftc. Found from where this file really is, so it works however it's run.
RUNTIME_DIR = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
if not os.path.isfile(os.path.join(RUNTIME_DIR, "python", "bin", "python3")):
    RUNTIME_DIR = ""
if RUNTIME_DIR:
    os.environ["PATH"] = os.pathsep.join([os.path.join(RUNTIME_DIR, "bin"), os.path.join(RUNTIME_DIR, "python", "bin"),
                                          os.environ.get("PATH", "")])
    os.environ.setdefault("PYTHONDONTWRITEBYTECODE", "1")  # the app's files stay as signed
VENV_PY = os.path.join(RUNTIME_DIR, "python", "bin", "python3") if RUNTIME_DIR else os.path.join(TOOLS_DIR, "venv", "bin", "python")
HOME_DIR = os.environ.get("SHOW_AND_TELL_HOME") or TOOLS_DIR
NO_NATIVE = bool(os.environ.get("SHOW_AND_TELL_NO_NATIVE"))
TEST_HOOKS = bool(os.environ.get("SHOW_AND_TELL_TEST"))
NO_BROWSER = bool(os.environ.get("SHOW_AND_TELL_NO_BROWSER"))
# The Mac app (desktop/) started this server and shows the page in its own window, so Chrome is never opened.
# session.json says so too, for a record.py run from any other terminal while the app is open.
IN_APP = bool(os.environ.get("SHOW_AND_TELL_APP"))
APP_ID = "dev.show-and-tell.app"
# Which recorder page to serve: "vue" (recorder/dist, the Vue app, built from recorder/app and committed,
# so using the skill needs no Node) or "dev" (the app from Vite's dev server, with hot reload: run
# `npm run dev` too).
UI = "dev" if os.environ.get("SHOW_AND_TELL_UI") == "dev" else "vue"
SAVED_DIR = os.path.join(HOME_DIR, "saved")  # Canvas pages the user chose to keep (☆ Save), across sessions
SETTINGS_PATH = os.path.join(HOME_DIR, "settings.json")
SESSION_PATH = os.path.join(HOME_DIR, "session.json")
SETTING_KEYS = ()  # the page has no settings now; kept so old settings files load
OVERLAY_SRC = os.path.join(HERE, "overlay.swift")
OVERLAY_BIN = "" if NO_NATIVE else os.path.join(TOOLS_DIR, "bin", "overlay")
CAMERA_SRC = os.path.join(HERE, "camera.swift")
CAMERA_BIN = "" if NO_NATIVE else os.path.join(TOOLS_DIR, "bin", "camera")
PORT = int(os.environ.get("SHOW_AND_TELL_PORT") or 47615)
CHROME = "/Applications/Google Chrome.app"
PAGE_GONE_AFTER = 20 * 60  # fallback: end the session when the page hasn't been seen for this long
CLAUDE_AWAY = 5 * 60  # no listener for this long (or ever): the app offers to start Claude
CLOSE_GRACE = 10  # after the page says it is closing, end unless it comes back (a reload) within this many seconds

class Wake:
    """A pipe that wakes canvas_watch() out of its kqueue wait."""

    def __init__(self):
        self.r, self.w = os.pipe()
        os.set_blocking(self.r, False)
        os.set_blocking(self.w, False)

    def set(self):
        try:
            os.write(self.w, b"x")
        except OSError:
            pass  # already pending

    def drain(self):
        try:
            while os.read(self.r, 64):
                pass
        except OSError:
            pass


CANVAS_WAKE = Wake()


class StateLock:
    """The lock around S. Leaving `with LOCK:` counts as "the state may have changed" and wakes whoever
    waits in LOCK.wait_change() (the page's live stream, the listener, the status overlay), so they wait
    for events instead of checking every 50 ms (energy: an idle server used to wake ~16 times a second).
    Readers that must not wake the others use `with LOCK.quiet():`."""

    def __init__(self):
        self._cond = threading.Condition(threading.Lock())
        self.gen = 0
        self._canvas = None

    def __enter__(self):
        self._cond.acquire()
        return self

    def __exit__(self, *exc):
        self.gen += 1
        canvas = S.get("canvas")
        if canvas is not self._canvas:  # a new Canvas page: point canvas_watch() at its file
            self._canvas = canvas
            CANVAS_WAKE.set()
        self._cond.notify_all()
        self._cond.release()

    @contextlib.contextmanager
    def quiet(self):
        with self._cond:
            yield self

    def changed(self):
        """Inside `with LOCK.quiet():`, after changing S: wake the waiters."""
        self.gen += 1
        self._cond.notify_all()

    def wait_change(self, since, timeout):
        """Wait until the state changes after generation `since` (or `timeout` seconds); returns the new one."""
        with self._cond:
            if self.gen == since:
                self._cond.wait(timeout)
            return self.gen


LOCK = StateLock()
S = {"messages": [], "status": "", "progress": [], "ended": False, "page_seen": time.time(), "page_left": None, "canvas": None, "points": {"version": 0, "marks": []}, "claude_seen": 0.0, "next_id": 1}
CTX = {}
WORK = queue.Queue()


def log(msg):
    print(time.strftime("%H:%M:%S ") + msg, file=sys.stderr, flush=True)


# ---------------------------------------------------------------- settings

def load_settings():
    try:
        with open(SETTINGS_PATH) as f:
            data = json.load(f)
    except (OSError, ValueError):
        return {}
    return {k: data[k] for k in SETTING_KEYS if isinstance(data.get(k), bool)}


def save_settings(body):
    data = json.loads(body or b"{}")
    clean = {k: data[k] for k in SETTING_KEYS if isinstance(data.get(k), bool)}
    write_json(SETTINGS_PATH, load_settings() | clean)


def write_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(data, f)
    os.replace(tmp, path)


# ---------------------------------------------------------------- processing

def probe_streams(path):
    if not os.path.exists(path) or os.path.getsize(path) == 0:
        return set()
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type", "-of", "json", path],
                         capture_output=True, text=True).stdout
    try:
        return {s["codec_type"] for s in json.loads(out).get("streams", [])}
    except (ValueError, KeyError):
        return set()


def copyable(path):
    """H.264 video no wider than 1920 can go into the .mp4 files without re-encoding."""
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name,width",
                          "-of", "csv=p=0", path], capture_output=True, text=True).stdout.strip().split(",")
    try:
        return out[0] == "h264" and int(out[1]) <= 1920
    except (IndexError, ValueError):
        return False


def compose(out_dir):
    """Build recording.mp4 (screen + audio, for playback) and screen.mp4 (screen only, for screenshots)."""
    screen = os.path.join(out_dir, "screen.webm")
    if not os.path.exists(screen) and os.path.exists(os.path.join(out_dir, "screen.mkv")):
        screen = os.path.join(out_dir, "screen.mkv")  # recorded from the screen bridge
    mic = os.path.join(out_dir, "mic.webm")
    cam = os.path.join(out_dir, "cam.webm")
    s_streams, m_streams = probe_streams(screen), probe_streams(mic)
    has_cam = os.path.exists(cam) and "video" in probe_streams(cam)
    if "video" not in s_streams:
        raise RuntimeError("The screen recording is empty. Was screen sharing stopped before recording started?")

    # Energy: the page records H.264 at most 1920 wide, so usually neither file needs the video
    # re-encoded: copy it as is and only convert the audio. (Re-encoding a 30 s clip twice took
    # ~10-27 CPU-seconds; copying takes a fraction of one.) The camera bubble still needs an encode.
    if not has_cam and copyable(screen):
        a_in = (["-i", mic] if "audio" in m_streams else [])
        a_map = (["-map", "1:a"] if "audio" in m_streams else ["-map", "0:a"] if "audio" in s_streams else [])
        cmds = [
            ["ffmpeg", "-v", "error", "-y", "-i", screen] + a_in + ["-map", "0:v"] + a_map + ["-c:v", "copy"]
            + (["-c:a", "aac", "-b:a", "128k"] if a_map else []) + ["-movflags", "+faststart", os.path.join(out_dir, "recording.mp4")],
            ["ffmpeg", "-v", "error", "-y", "-i", screen, "-map", "0:v", "-c:v", "copy", "-an",
             "-movflags", "+faststart", os.path.join(out_dir, "screen.mp4")],
        ]
        if all(subprocess.run(c, capture_output=True).returncode == 0 for c in cmds):
            return bool(a_map)
        log("Copying the clip failed; re-encoding it instead")

    inputs = ["-i", screen] + (["-i", mic] if "audio" in m_streams else [])
    if not has_cam:
        filters = ["[0:v]scale=w='min(1920,iw)':h=-2,scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1,split=2[vout][scr2]"]
    else:
        # Webcam on: your face in a round bubble with a thin lime ring, top right, burned into
        # recording.mp4 (the one you watch and download). screen.mp4 stays clean for screenshots.
        ci = len(inputs) // 2
        inputs += ["-i", cam]
        ring = "gt(hypot(X-W/2,Y-H/2),W/2-W*0.025)"
        filters = [
            "[0:v]scale=w='min(1920,iw)':h=-2,scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1,split=2[base][scr2]",
            f"[{ci}:v]crop='min(iw,ih)':'min(iw,ih)',scale=320:320,hflip,format=yuva420p,"
            f"geq=lum='if({ring},194,lum(X,Y))':cb='if({ring},57,cb(X,Y))':cr='if({ring},121,cr(X,Y))'"
            ":a='if(lte(hypot(X-W/2,Y-H/2),W/2),255,0)'[cam]",
            "[base][cam]overlay=x=W-w-40:y=40:eof_action=pass[vout]",
        ]
    audio = (["[0:a]"] if "audio" in s_streams else []) + (["[1:a]"] if "audio" in m_streams else [])
    if len(audio) == 2:
        filters.append("[0:a][1:a]amix=inputs=2:duration=longest:normalize=0[aout]")
        amap = ["-map", "[aout]"]
    elif audio:
        amap = ["-map", audio[0].strip("[]")]
    else:
        amap = []

    enc = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p"]
    cmd = (["ffmpeg", "-v", "error", "-y"] + inputs + ["-filter_complex", ";".join(filters)]
           + ["-map", "[vout]"] + amap + enc + (["-c:a", "aac", "-b:a", "128k"] if amap else [])
           + ["-movflags", "+faststart", os.path.join(out_dir, "recording.mp4")]
           + ["-map", "[scr2]"] + enc + ["-an", os.path.join(out_dir, "screen.mp4")])
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError("ffmpeg failed: " + res.stderr[-1500:])
    return bool(amap)


# ---------------------------------------------------------------- overlay

def prebuilt(src):
    """The app's own build of a Swift helper (bin/overlay for overlay.swift), or ''."""
    exe = os.path.join(RUNTIME_DIR, "bin", os.path.splitext(os.path.basename(src))[0]) if RUNTIME_DIR else ""
    return exe if exe and os.path.isfile(exe) else ""


def can_build():
    return bool(prebuilt(OVERLAY_SRC) or shutil.which("swiftc"))


def swift_build(src, out):
    """Compile a Swift helper, or copy the app's build of it (a Mac without Xcode has no swiftc)."""
    exe = prebuilt(src)
    if exe:
        try:
            shutil.copyfile(exe, out)
            os.chmod(out, 0o755)
            return subprocess.CompletedProcess([], 0, "", "")
        except OSError as e:
            return subprocess.CompletedProcess([], 1, "", str(e))
    if not shutil.which("swiftc"):
        return subprocess.CompletedProcess([], 1, "", "swiftc is missing (install Xcode's command line tools)")
    return subprocess.run(["swiftc", "-O", src, "-o", out], capture_output=True, text=True)


def build_overlay():
    if NO_NATIVE:
        return
    """Compile overlay.swift and camera.swift once (and again when they change). Both are optional."""
    if sys.platform != "darwin" or not can_build():
        return
    build_camera()
    build_screen()
    try:
        if os.path.exists(OVERLAY_BIN) and os.path.getmtime(OVERLAY_BIN) >= os.path.getmtime(OVERLAY_SRC):
            return
        os.makedirs(os.path.dirname(OVERLAY_BIN), exist_ok=True)
        log("Building the overlay (clicks, pointing, drawing)...")
        res = swift_build(OVERLAY_SRC, OVERLAY_BIN + ".tmp")
        if res.returncode == 0:
            os.replace(OVERLAY_BIN + ".tmp", OVERLAY_BIN)
            log("Overlay ready.")
        else:
            log("Overlay build failed; clips will work without it.\n" + res.stderr[-1500:])
    except OSError as e:
        log(f"Overlay unavailable: {e}")


SCREEN_SRC = os.path.join(HERE, "screen.swift")
# Named "Show & Tell.app": System Settings lists apps by their file name.
SCREEN_APP = "" if NO_NATIVE else os.path.join(TOOLS_DIR, "bin", "Show & Tell.app")
OLD_SCREEN_APP = os.path.join(TOOLS_DIR, "bin", "ShowAndTellScreen.app")  # its first name; moved on build
SCREEN_PLIST = """<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>dev.show-and-tell.screen</string>
<key>CFBundleName</key><string>Show &amp; Tell</string><key>CFBundleDisplayName</key><string>Show &amp; Tell</string>
<key>CFBundleIconFile</key><string>ShowAndTell</string><key>CFBundleExecutable</key><string>screen</string>
<key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/>
<key>NSScreenCaptureUsageDescription</key><string>Show &amp; Tell records the screen or window you pick, for your clips.</string></dict></plist>
"""


def build_screen():
    """Build the screen bridge (screen.swift) as a small app named Show & Tell, with the Show & Tell
    icon, so macOS asks for and remembers Screen Recording permission for it by name. Compiled only
    when the source changes; its name, icon and signature are kept up to date every time. Signed ad hoc
    but identified by its bundle ID (not this build's hash), so the permission survives a rebuild.
    Optional: without it, Chrome's picker is used."""
    if not SCREEN_APP or sys.platform != "darwin" or not can_build():
        return
    if os.path.isdir(OLD_SCREEN_APP) and not os.path.exists(SCREEN_APP):
        os.rename(OLD_SCREEN_APP, SCREEN_APP)
    exe = os.path.join(SCREEN_APP, "Contents", "MacOS", "screen")
    plist = os.path.join(SCREEN_APP, "Contents", "Info.plist")
    icon_src = os.path.join(HERE, "assets", "ShowAndTell.icns")
    icon = os.path.join(SCREEN_APP, "Contents", "Resources", "ShowAndTell.icns")
    changed = False
    try:
        if not (os.path.exists(exe) and os.path.getmtime(exe) >= os.path.getmtime(SCREEN_SRC)):
            os.makedirs(os.path.dirname(exe), exist_ok=True)
            res = swift_build(SCREEN_SRC, exe + ".tmp")
            if res.returncode != 0:
                log("Screen bridge build failed; Chrome's picker is used.\n" + res.stderr[-800:])
                return
            os.replace(exe + ".tmp", exe)
            changed = True
        if not os.path.exists(plist) or open(plist).read() != SCREEN_PLIST:
            with open(plist, "w") as f:
                f.write(SCREEN_PLIST)
            changed = True
        if os.path.exists(icon_src) and (not os.path.exists(icon) or open(icon, "rb").read() != open(icon_src, "rb").read()):
            os.makedirs(os.path.dirname(icon), exist_ok=True)
            shutil.copyfile(icon_src, icon)
            changed = True
        if changed:
            subprocess.run(["codesign", "-s", "-", "--force", "-r=designated => identifier \"dev.show-and-tell.screen\"", SCREEN_APP],
                           capture_output=True)
            subprocess.run(["touch", SCREEN_APP])  # so Finder and System Settings pick up the new name and icon
            log("Screen bridge built.")
    except OSError as e:
        log(f"Screen bridge unavailable: {e}")


SCREEN = {"lock": threading.Lock(), "port": None, "source": None, "url": None}


def screen_ask(*args, wait=20):
    """Run the screen app (launched with `open`, so it's its own app to macOS) and return its answer."""
    if not SCREEN_APP or not os.path.isdir(SCREEN_APP):
        return None
    out = os.path.join(tempfile.mkdtemp(prefix="show-and-tell-screen-"), "answer")
    try:
        subprocess.run(["open", "-gna", SCREEN_APP, "--args", *args, "--out", out, "--parent", str(os.getpid())],
                       capture_output=True, timeout=10)
    except (OSError, subprocess.TimeoutExpired):
        return None
    end = time.time() + wait
    while time.time() < end:
        if os.path.exists(out):
            with open(out) as f:
                return f.read().strip()
        time.sleep(0.1)
    return None


def screen_stop():
    with SCREEN["lock"]:
        port = SCREEN["port"]
        SCREEN.update(port=None, source=None, url=None)
    if port:
        subprocess.run(["pkill", "-f", f"screen --serve {port} "], capture_output=True)


def screen_start(src):
    """Serve the picked display or window (src: {"kind", "id", "name"}). Returns {url, w, h, name} or {"none"}."""
    screen_stop()
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    kind = "--window" if src.get("kind") == "window" else "--display"
    ans = screen_ask("--serve", str(port), kind, str(int(src.get("id") or 0)), wait=20) or ""
    if not ans.startswith("ready"):
        return {"none": ans[ans.find(" ", 6) + 1:] if ans.startswith("error") else "the screen bridge didn't start"}
    _, w, hh = (ans.split() + ["0", "0"])[:3]
    with SCREEN["lock"]:
        SCREEN.update(port=port, source=src, url=f"http://127.0.0.1:{port}/stream.mjpg")
    write_json(CAPTURE_PATH, {"source": "Entire screen", "native": src})
    log(f"Sharing (native): {src.get('name')}")
    return {"url": f"http://127.0.0.1:{port}/stream.mjpg", "w": int(w), "h": int(hh), "name": src.get("name"),
            "kind": src.get("kind")}


FAKE_SCREEN = TEST_HOOKS and bool(os.environ.get("SHOW_AND_TELL_FAKE_SCREEN"))  # e2e tests: no macOS capture


def screen_list():
    """The screens and windows to pick from, with thumbnails, or {"permission": False} / {"none": why}."""
    if FAKE_SCREEN:
        thumb = base64.b64encode(subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x200", "-frames:v", "1",
                                                 "-f", "mjpeg", "-"], capture_output=True).stdout).decode()
        return {"displays": [{"id": 1, "name": "Entire screen", "w": 1920, "h": 1200, "thumb": thumb}],
                "windows": [{"id": 42, "title": "Notes: groceries", "app": "Notes", "w": 900, "h": 700, "thumb": thumb}]}
    if not SCREEN_APP or not os.path.isdir(SCREEN_APP):
        return {"none": "no screen bridge"}
    if (screen_ask("--check", wait=10) or "") != "granted":
        return {"permission": False}
    ans = screen_ask("--list", wait=30) or ""
    try:
        return json.loads(ans)
    except ValueError:
        return {"none": ans or "no answer"}


FAKE_FRAMES = []


def fake_screen_start(src):
    """e2e tests: a test pattern, served by this server as Motion JPEG, like the bridge would."""
    if not FAKE_FRAMES:
        d = tempfile.mkdtemp(prefix="show-and-tell-fake-screen-")
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=1280x800:rate=15", "-frames:v", "30",
                        "-q:v", "6", os.path.join(d, "%03d.jpg")], capture_output=True)
        FAKE_FRAMES.extend(open(os.path.join(d, f), "rb").read() for f in sorted(os.listdir(d)))
    with SCREEN["lock"]:
        SCREEN.update(port=None, source=src, url=f"http://127.0.0.1:{CTX['port']}/api/test/fake-screen.mjpg")
    write_json(CAPTURE_PATH, {"source": "Entire screen", "native": src})
    return {"url": SCREEN["url"], "w": 1280, "h": 800, "name": src.get("name"), "kind": src.get("kind")}


def screen_rec_start(m):
    """While a clip records with the native screen, save its frames to screen.mkv (copied, not re-encoded)."""
    with SCREEN["lock"]:
        url = SCREEN["url"]
    if not url:
        return
    try:
        m["_screenrec"] = subprocess.Popen(
            ["ffmpeg", "-v", "error", "-y", "-use_wallclock_as_timestamps", "1", "-f", "mpjpeg", "-i",
             url, "-c", "copy", os.path.join(m["dir"], "screen.mkv")],
            stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except OSError as e:
        log(f"Couldn't record the screen: {e}")


def screen_rec_stop(m):
    proc = m.pop("_screenrec", None)
    if proc and proc.poll() is None:
        try:
            proc.stdin.write(b"q")
            proc.stdin.flush()
            proc.wait(5)
        except (OSError, subprocess.TimeoutExpired):
            proc.kill()


def build_camera():
    if NO_NATIVE:
        return
    try:
        if os.path.exists(CAMERA_BIN) and os.path.getmtime(CAMERA_BIN) >= os.path.getmtime(CAMERA_SRC):
            return
        os.makedirs(os.path.dirname(CAMERA_BIN), exist_ok=True)
        res = swift_build(CAMERA_SRC, CAMERA_BIN + ".tmp")
        if res.returncode == 0:
            os.replace(CAMERA_BIN + ".tmp", CAMERA_BIN)
            log("Camera bridge ready (iPhone via Continuity Camera).")
        else:
            log("Camera bridge build failed; the camera button uses Chrome's cameras.\n" + res.stderr[-800:])
    except OSError as e:
        log(f"Camera bridge unavailable: {e}")


# ---------------------------------------------------------------- iPhone camera (Continuity Camera)
#
# Chrome doesn't list Continuity Camera, so the camera button asks here first: if an iPhone is
# nearby, camera.swift captures it and serves Motion JPEG on 127.0.0.1, and the page shows that in
# the camera tile. Otherwise the page uses Chrome's own camera, as before.
CAMERA = {"proc": None, "port": None, "name": None, "lock": threading.Lock()}


def camera_start():
    """Start the iPhone bridge. Returns {"url", "name"}, or {"none": reason} to use Chrome's camera."""
    with CAMERA["lock"]:
        if CAMERA["proc"] and CAMERA["proc"].poll() is None:
            return {"url": f"http://127.0.0.1:{CAMERA['port']}/stream.mjpg", "name": CAMERA["name"]}
        if not os.path.exists(CAMERA_BIN):
            return {"none": "no bridge"}
        try:
            cams = json.loads(subprocess.run([CAMERA_BIN, "--list"], capture_output=True, text=True, timeout=10).stdout or "[]")
        except (OSError, ValueError, subprocess.TimeoutExpired):
            cams = []
        if not any(c.get("iphone") for c in cams):
            return {"none": "no iPhone nearby"}
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        try:
            proc = subprocess.Popen([CAMERA_BIN, "--serve", str(port)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                    stderr=subprocess.DEVNULL, text=True)
        except OSError as e:
            return {"none": str(e)}
        # "ready <name>" once it's listening; the first time, macOS may ask for camera access first.
        line = [None]
        reader = threading.Thread(target=lambda: line.__setitem__(0, proc.stdout.readline()), daemon=True)
        reader.start()
        reader.join(30)
        if not (line[0] or "").startswith("ready"):
            proc.kill()
            return {"none": {3: "no iPhone nearby", 5: "camera access is off"}.get(proc.poll(), "the iPhone camera didn't start")}
        CAMERA.update(proc=proc, port=port, name=line[0][6:].strip())
        log(f"iPhone camera on: {CAMERA['name']}")
        return {"url": f"http://127.0.0.1:{port}/stream.mjpg", "name": CAMERA["name"]}


def markup_message(req):
    """A message from marks drawn on the Canvas: a screenshot of the page with the marks on it
    (through Chrome, since the page can't capture its own sandboxed Canvas), and each mark in words
    with the page element it's on."""
    sketch = req.get("mode") == "sketch"  # A: a blank whiteboard; otherwise B: marks over the Canvas page
    marks = [m for m in (req.get("marks") or []) if isinstance(m, dict)][:60]
    if not marks:
        return {"error": "no marks"}
    rect = req.get("rect") or {}
    title = str(req.get("title") or "")[:120]
    note = str(req.get("note") or "").strip()[:4000]
    c = S["canvas"] or {}
    page = "" if sketch else (c.get("url") or (os.path.join(c["dir"], c["file"]) if c.get("dir") else ""))
    with LOCK:
        m = new_message(kind="text", state="recording", text="")
    shot, scale = os.path.join(m["dir"], "sketch.png" if sketch else "markup.png"), 1.0
    try:
        ws = cdp.WS(cdp.recorder_page(f"http://localhost:{CTX['port']}"), timeout=10)
        r = ws.call("Page.captureScreenshot", format="png", captureBeyondViewport=False,
                    clip={"x": float(rect["x"]), "y": float(rect["y"]), "width": float(rect["w"]), "height": float(rect["h"]), "scale": 1})
        ws.close()
        with open(shot, "wb") as f:
            f.write(base64.b64decode(r["data"]))
        with open(shot, "rb") as f:  # PNG size from its header: the shot may be at device pixels
            head = f.read(24)
        scale = int.from_bytes(head[16:20], "big") / max(1.0, float(rect["w"]))
    except Exception as e:  # no screenshot: the marks in words still say where
        log(f"Markup screenshot failed: {e}")
        shot = None
    W, H = (round(float(rect.get("w", 0)) * scale), round(float(rect.get("h", 0)) * scale))
    px = lambda v: round(float(v) * scale)
    lines = []
    for i, k in enumerate(marks, 1):
        b = k.get("box") or {}
        where = f"at ({px(b.get('x', 0))}, {px(b.get('y', 0))}), {px(b.get('w', 0))}×{px(b.get('h', 0))}"
        if k.get("from") and k.get("to"):
            where = f"from ({px(k['from'][0])}, {px(k['from'][1])}) to ({px(k['to'][0])}, {px(k['to'][1])})"
        what = str(k.get("what") or "mark")[:60]
        text = str(k.get("text") or "").strip()[:300]
        el = k.get("element") or {}
        on = ""
        if el.get("selector"):
            on = f" — {'pointing at' if k.get('from') else 'on'} `{str(el['selector'])[:200]}`" + (f" (“{str(el.get('text', ''))[:80]}”)" if el.get("text") else "")
            alt = k.get("near") or {}
            if alt.get("selector"):
                on += f", or near `{str(alt['selector'])[:200]}`" + (f" (“{str(alt.get('text', ''))[:80]}”)" if alt.get("text") else "")
        lines.append(f"{i}. **{what}**" + (f" “{text}”" if text else "") + f" {where}{on}")
    shapes_path = os.path.join(m["dir"], "shapes.json")  # the drawing itself (a Quickdraw snapshot)
    with open(shapes_path, "w") as f:
        json.dump(req.get("shapes") or {}, f)
    if sketch:
        md = ["# Sketch", "", "The user sketched this on a whiteboard and sent it (an idea, a layout, a flow).", ""]
    else:
        md = ["# Markup on the Canvas", "",
              f"The user drew on the Canvas page{f' “{title}”' if title else ''}" + (f" (`{page}`)" if page else "") + " and sent it.", ""]
    if note:
        md += ["They wrote:", ""] + ["> " + l for l in note.splitlines()] + [""]
    if shot:
        md += [f"![{'Sketch' if sketch else 'Markup'}]({os.path.basename(shot)})  ", f"`{shot}`", "",
               ("The image is their sketch." if sketch else "The screenshot shows the page with their marks on it.")
               + f" Positions below are pixels on that {W}x{H} image.", ""]
    else:
        md += ["(No screenshot could be taken; open the page above to see it.)", ""]
    md += ["## " + ("Shapes" if sketch else "Marks"), ""] + lines + ["",
           f"The exact drawing (every stroke, shape and label, as a Quickdraw snapshot) is `{shapes_path}`.", ""]
    prompt = os.path.join(m["dir"], "prompt.md")
    with open(prompt, "w") as f:
        f.write("\n".join(md))
    with open(os.path.join(m["dir"], "marks.json"), "w") as f:
        json.dump({"title": title, "page": page, "rect": rect, "scale": scale, "marks": marks}, f, indent=1)
    n = f"{len(marks)} {'shape' if sketch else 'mark'}{'s' if len(marks) != 1 else ''}"
    summary = (f"✏︎ Sketch: {n}" if sketch else f"✏︎ Drew on the Canvas{f' ({title})' if title else ''}: {n}") + (f"\n\n{note}" if note else "")
    update(m["id"], state="ready", text=summary, prompt=prompt, **({"thumb": shot} if shot else {}))
    return {"id": m["id"]}


def camera_rec_start(m):
    """While a clip records, save the iPhone feed to camera.mkv: the helper's JPEGs copied as they
    come (no re-encoding, so it costs next to nothing). The Mac's own camera is recorded by the page."""
    with CAMERA["lock"]:
        if not CAMERA["proc"] or CAMERA["proc"].poll() is not None:
            return
        url = f"http://127.0.0.1:{CAMERA['port']}/stream.mjpg"
    try:
        m["_camrec"] = subprocess.Popen(
            ["ffmpeg", "-v", "error", "-y", "-use_wallclock_as_timestamps", "1", "-f", "mpjpeg", "-i", url,
             "-c", "copy", os.path.join(m["dir"], "camera.mkv")],
            stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except OSError as e:
        log(f"Couldn't record the iPhone camera: {e}")


def camera_rec_stop(m):
    proc = m.pop("_camrec", None)
    if proc and proc.poll() is None:
        try:
            proc.stdin.write(b"q")  # ffmpeg's own "stop": finishes the file properly
            proc.stdin.flush()
            proc.wait(5)
        except (OSError, subprocess.TimeoutExpired):
            proc.kill()


def camera_stop():
    with CAMERA["lock"]:
        proc = CAMERA["proc"]
        CAMERA.update(proc=None, port=None, name=None)
    if proc and proc.poll() is None:
        try:
            proc.stdin.close()  # it exits when its stdin closes
            proc.wait(2)
        except (OSError, subprocess.TimeoutExpired):
            proc.kill()


def start_overlay(m):
    if not os.path.exists(OVERLAY_BIN):
        return
    try:
        proc = subprocess.Popen([OVERLAY_BIN], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, text=True)
    except OSError as e:
        log(f"Overlay didn't start: {e}")
        return
    m["_overlay"] = proc

    def read():
        with open(os.path.join(m["dir"], "events.jsonl"), "a") as f:
            for line in proc.stdout:
                try:
                    ev = json.loads(line)
                except ValueError:
                    continue
                if ev.get("type") == "send":
                    update(m["id"], stop=True)  # the page sees this and sends the clip
                    continue
                if ev.get("type") in ("click", "dwell") and "gx" in ev:
                    # Point at code, not pixels: what element is under the pointer in the Canvas.
                    el = cdp.element_at(ev["gx"], ev["gy"], f"http://localhost:{CTX['port']}")
                    if el:
                        ev["element"] = el
                if ev.get("type") in ("click", "dwell", "draw"):
                    f.write(json.dumps(ev) + "\n")
                    f.flush()
    threading.Thread(target=read, daemon=True).start()


# The status overlay runs for the whole conversation: a screen-wide 3-2-1 before
# each clip, and a lime light around the screen edge with what Claude is doing.
STATUS = {"proc": None, "shown": None}
TAKES = {}  # demo takes: id -> {"dir", "created", "ready"}


def status_events(proc):
    """⌥Space from the status overlay, pressed in any app: the page starts a clip, or sends the one recording."""
    for line in proc.stdout:
        try:
            ev = json.loads(line)
        except ValueError:
            continue
        if ev.get("type") == "hotkey" and ev.get("key") == "option-e":
            edit_key(bool(ev.get("down")))
        elif ev.get("type") == "hotkey":
            with LOCK:
                S["hotkey"] = (S.get("hotkey") or 0) + 1


def edit_key(down):
    """⌥E held (point, say, done): the page starts a quick-edit clip on press and sends it on release."""
    with LOCK:
        S["editKey"] = {"n": (S.get("editKey") or {}).get("n", 0) + 1, "down": down}


def status_overlay(line):
    """Send one command (countdown N / busy TEXT / idle) to the status overlay, starting it if needed."""
    if not os.path.exists(OVERLAY_BIN):
        return False
    proc = STATUS["proc"]
    if not proc or proc.poll() is not None:
        try:
            proc = STATUS["proc"] = subprocess.Popen([OVERLAY_BIN, "--status"], stdin=subprocess.PIPE,
                                                     stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
            threading.Thread(target=status_events, args=(proc,), daemon=True).start()
        except OSError as e:
            log(f"Status overlay didn't start: {e}")
            return False
        STATUS["shown"] = None
    try:
        proc.stdin.write(line.replace("\n", " ") + "\n")
        proc.stdin.flush()
        return True
    except OSError:
        return False


EDGE_GLOW = bool(os.environ.get("SHOW_AND_TELL_EDGE_GLOW"))


def canvas_watch():
    """Wake the page's live stream the moment Claude writes the Canvas file (streaming a page in, or
    editing it), through kqueue: no checking the file 10 times a second while a page is up. It watches
    the file (writes, appends) and its folder (an editor that saves by replacing the file)."""
    kq, fds, watching = select.kqueue(), [], None
    flags = select.KQ_EV_ADD | select.KQ_EV_CLEAR
    vnode = select.KQ_NOTE_WRITE | select.KQ_NOTE_EXTEND | select.KQ_NOTE_ATTRIB | select.KQ_NOTE_DELETE | select.KQ_NOTE_RENAME
    kq.control([select.kevent(CANVAS_WAKE.r, select.KQ_FILTER_READ, flags)], 0, 0)
    while not S["ended"]:
        with LOCK.quiet():
            c = S["canvas"] or {}
            f = os.path.join(c["dir"], c["file"]) if c.get("dir") else None
        evs = []
        if f != watching or not fds:
            for fd in fds:
                os.close(fd)  # closing a descriptor removes its kevents
            fds, watching = [], f
            for path in ([f, os.path.dirname(f)] if f else []):
                try:
                    fd = os.open(path, 0x8000)  # O_EVTONLY: watch without keeping the volume busy
                except OSError:
                    continue
                fds.append(fd)
                kq.control([select.kevent(fd, select.KQ_FILTER_VNODE, flags, vnode)], 0, 0)
        try:
            # No timeout while nothing changes; 2 s only if the file isn't there yet (to retry opening it).
            evs = kq.control(None, 8, None if len(fds) == 2 or not f else 2)
        except (OSError, InterruptedError):
            time.sleep(0.5)
        CANVAS_WAKE.drain()
        if any(e.ident != CANVAS_WAKE.r for e in evs):
            if any(e.fflags & (select.KQ_NOTE_DELETE | select.KQ_NOTE_RENAME) for e in evs) or any(e.ident == (fds[1] if len(fds) > 1 else -1) for e in evs):
                watching = None  # replaced or moved: open the file again
            with LOCK:
                pass  # wakes the live stream, which reads the new text


def status_watch():
    """Mirror Claude's working state onto the status overlay."""
    gen = 0
    while not S["ended"]:
        with LOCK.quiet():
            gen = LOCK.gen
            working = any(m.get("state") == "claimed" for m in S["messages"])
            # The light around the screen's edge while Claude works is off: the page's own line across
            # the top of the Canvas says it (one loader, not two). EDGE_GLOW brings it back.
            want = "busy" if working and EDGE_GLOW else "idle"
        if STATUS["proc"] and STATUS["proc"].poll() is not None:
            STATUS["shown"] = None  # the overlay went away (rebuilt, killed): show the state again
        if want != STATUS["shown"] and (working or STATUS["proc"]):
            if status_overlay(want):
                STATUS["shown"] = want
        LOCK.wait_change(gen, 2)  # wakes on a change; every 2 s it checks the overlay is still there
    proc = STATUS["proc"]
    if proc and proc.poll() is None:
        try:
            proc.stdin.close()
        except OSError:
            pass


def stop_overlay(m):
    proc = m.pop("_overlay", None)
    if proc and proc.poll() is None:
        try:
            proc.stdin.close()
            proc.wait(timeout=2)
        except (OSError, subprocess.TimeoutExpired):
            proc.kill()


def update(mid, **fields):
    with LOCK:
        for m in S["messages"]:
            if m["id"] == mid:
                m.update(fields)
                return m


# ---------------------------------------------------------------- live transcription (whisper.cpp)
#
# With whisper.cpp installed (brew install whisper-cpp) and its model in ~/.show-and-tell/models,
# a whisper-server runs for the session (the model stays loaded, on the Mac's GPU), and each clip
# is transcribed WHILE you talk: every few seconds the new audio up to the last pause is sent off,
# so words are never cut in half, with the text so far as context. When you hit Send only the
# last few seconds are left. Anything missing or failing falls back to faster-whisper, as before.

MODELS_DIR = os.path.join(TOOLS_DIR, "models")
WHISPER = {"proc": None, "port": None}
LIVE_EVERY = 3.0         # seconds between looks at the growing recording
LIVE_MIN = 4.0           # don't send less than this much new audio mid-recording
LIVE_MAX = 15.0          # if nobody pauses for this long, cut anyway
SILENCE = "silencedetect=noise=-32dB:d=0.25"


def _opt(name, default=None):
    """An option from the session's extra process_video args (e.g. --model small, --language en)."""
    extra = CTX.get("extra") or []
    return extra[extra.index(name) + 1] if name in extra and extra.index(name) + 1 < len(extra) else default


def whisper_model_path():
    path = os.path.join(MODELS_DIR, f"ggml-{_opt('--model', os.environ.get('SHOW_AND_TELL_MODEL', 'base'))}.bin")
    return path if os.path.exists(path) and shutil.which("whisper-server") else None


def whisper_start():
    model = whisper_model_path()
    if not model:
        return False
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    try:
        proc = subprocess.Popen(["whisper-server", "-m", model, "--host", "127.0.0.1", "--port", str(port), "-t", "4"],
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except OSError as e:
        log(f"whisper-server didn't start: {e}")
        return False
    WHISPER.update(proc=proc, port=port)
    for _ in range(120):  # loading the model takes a moment
        try:
            urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=0.5).read()
            log(f"whisper.cpp ready on port {port} (live transcription on)")
            return True
        except OSError:
            if proc.poll() is not None:
                break
            time.sleep(0.25)
    log("whisper-server didn't come up; transcribing with faster-whisper")
    WHISPER.update(proc=None, port=None)
    return False


def whisper_ok():
    return bool(WHISPER["proc"] and WHISPER["proc"].poll() is None)


def to_wav(src, out, start=0.0, length=None):
    """16 kHz mono WAV of src from `start` seconds (for `length` seconds). Reads a still-growing webm fine."""
    cmd = ["ffmpeg", "-v", "error", "-y", "-i", src, "-ss", f"{start:.3f}"] + (["-t", f"{length:.3f}"] if length else []) \
        + ["-vn", "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", out]
    return subprocess.run(cmd, capture_output=True).returncode == 0 and os.path.exists(out) and os.path.getsize(out) > 44


def wav_seconds(path):
    return max(0.0, (os.path.getsize(path) - 44) / 32000)


def silences(wav):
    """[(start, end)] of the pauses in a WAV."""
    err = subprocess.run(["ffmpeg", "-v", "info", "-nostats", "-i", wav, "-af", SILENCE, "-f", "null", "-"],
                         capture_output=True, text=True).stderr
    starts = [float(x) for x in re.findall(r"silence_start: ([\d.]+)", err)]
    ends = [float(x) for x in re.findall(r"silence_end: ([\d.]+)", err)]
    return [(s, ends[i] if i < len(ends) else None) for i, s in enumerate(starts)]


def whisper_transcribe(wav, prompt=""):
    """Segments from the session's whisper-server: [{start, end, text}], times from the WAV's start."""
    boundary = "----show-and-tell-" + str(time.time_ns())
    fields = {"response_format": "verbose_json", "temperature": "0", "language": _opt("--language", "auto")}
    if prompt:
        fields["prompt"] = prompt[-220:]
    body = b"".join(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n".encode() for k, v in fields.items())
    with open(wav, "rb") as f:
        body += (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.wav\"\r\n"
                 "Content-Type: audio/wav\r\n\r\n").encode() + f.read() + f"\r\n--{boundary}--\r\n".encode()
    req = urllib.request.Request(f"http://127.0.0.1:{WHISPER['port']}/inference", data=body,
                                 headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
    with urllib.request.urlopen(req, timeout=120) as r:
        data = json.loads(r.read())
    # whisper.cpp marks silence and speaker turns ("[BLANK_AUDIO]", "(music)", ">>"): not words, so drop them.
    clean = lambda t: re.sub(r"\s{2,}", " ", re.sub(r"\[[A-Z_ ]+\]|\((?:music|silence|blank audio|inaudible)\)|^\s*>>\s*|\s>>\s", " ", t, flags=re.I)).strip()
    segs = [{"start": round(float(s["start"]), 2), "end": round(float(s["end"]), 2), "text": clean(s["text"])}
            for s in data.get("segments", []) if clean(s.get("text", ""))]
    # Whisper "hears" things in pure silence ("Thank you."); drop a part that's nearly all pause.
    quiet = sum(((e if e is not None else wav_seconds(wav)) - s) for s, e in silences(wav))
    if wav_seconds(wav) and quiet / wav_seconds(wav) > 0.9:
        return [], data.get("language")
    return segs, data.get("language")


class Live:
    """Transcribes one clip's mic recording while it's being recorded."""

    def __init__(self, m):
        self.m, self.mic = m, os.path.join(m["dir"], "mic.webm")
        self.done_to, self.segments, self.language, self.failed = 0.0, [], None, False
        self.stop, self.lock = threading.Event(), threading.Lock()
        threading.Thread(target=self.loop, daemon=True).start()

    def _send(self, wav, offset):
        segs, lang = whisper_transcribe(wav, " ".join(s["text"] for s in self.segments))
        self.language = self.language or lang
        self.segments += [{"start": round(s["start"] + offset, 2), "end": round(s["end"] + offset, 2), "text": s["text"]} for s in segs]

    def step(self, final=False):
        """Transcribe new audio up to the last pause (or all of it, at the end)."""
        if not os.path.exists(self.mic) or os.path.getsize(self.mic) == 0:
            return
        tmp = os.path.join(self.m["dir"], "live.wav")
        if not to_wav(self.mic, tmp, self.done_to):
            return
        have = wav_seconds(tmp)
        cut = have
        if not final:
            if have < LIVE_MIN:
                return
            # the middle of the last pause that's at least LIVE_MIN in and ends before the newest audio
            pauses = [(s + e) / 2 for s, e in silences(tmp) if e is not None and s >= LIVE_MIN - 1 and e < have - 0.2]
            cut = pauses[-1] if pauses else (LIVE_MAX if have >= LIVE_MAX else None)
            if cut is None:
                return
        part = os.path.join(self.m["dir"], "live-part.wav")
        if cut < have:
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", tmp, "-t", f"{cut:.3f}", "-c", "copy", part], capture_output=True)
        else:
            os.replace(tmp, part)
        self._send(part, self.done_to)
        self.done_to += cut

    def loop(self):
        # Look more often until the first draft is out (read while you talk), then at the usual pace.
        while not self.stop.wait(LIVE_EVERY if self.m.get("draft") else 1.5):
            with self.lock:
                try:
                    self.step()
                    self.draft()
                except Exception as e:  # the final pass at Send will redo what's missing
                    log(f"Live transcription hiccup (message {self.m['id']}): {e}")

    DRAFT_WORDS = 6

    def draft(self):
        """Read while you talk: once there's enough to go on, write what's been said so far as a draft
        the listener hands Claude straight away (once per clip), before Send."""
        if self.m.get("draft") or self.stop.is_set():
            return
        words = " ".join(s["text"] for s in self.segments).strip()
        if len(words.split()) < self.DRAFT_WORDS:
            return
        path = os.path.join(self.m["dir"], "draft.md")
        with open(path, "w") as f:
            f.write("# Draft: the user is still recording\n\n"
                    "What they've said so far (live transcript; it may stop mid-sentence):\n\n> " + words + "\n\n"
                    "Don't reply yet. Use this head start: read the code or files it's about, plan the page. "
                    "The full clip, with screenshots and the rest of what they say, arrives when they press Send: "
                    "run the listener again to get it.\n")
        with LOCK:
            self.m["draft"] = path

    def finish(self, out_path):
        """Stop, transcribe the rest, write transcript.json. Returns False if it couldn't."""
        self.stop.set()
        with self.lock:
            try:
                self.step(final=True)
            except Exception as e:
                log(f"Live transcription failed (message {self.m['id']}): {e}; using faster-whisper")
                return False
        for f in ("live.wav", "live-part.wav"):
            try:
                os.remove(os.path.join(self.m["dir"], f))
            except OSError:
                pass
        with open(out_path, "w") as f:
            json.dump({"language": self.language, "segments": self.segments, "live": True}, f, indent=1)
        return True


# The clip pipeline (screenshots + Whisper) runs in one long-lived process per session,
# pipeline_server.py, so Python, the imports and the Whisper model load once, not per clip.
PIPE = {"proc": None, "lock": threading.Lock(), "waiters": {}}


def pipeline_start():
    """Start the session's pipeline_server.py (and a thread that hands each answer to its caller)."""
    if not os.path.exists(VENV_PY):
        return None
    try:
        proc = subprocess.Popen([VENV_PY, os.path.join(HERE, "pipeline_server.py")], stdin=subprocess.PIPE,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, bufsize=1,
                                env=dict(os.environ, SHOW_AND_TELL_PRELOAD="0" if whisper_ok() else "1"))
    except OSError as e:
        log(f"Clip pipeline didn't start: {e}")
        return None

    def answers():
        for line in proc.stdout:
            try:
                res = json.loads(line)
            except ValueError:
                continue
            w = PIPE["waiters"].pop(res.get("id"), None)
            if w:
                w["res"] = res
                w["event"].set()
        for w in list(PIPE["waiters"].values()):  # it died: nobody waits forever
            w["event"].set()
        PIPE["waiters"].clear()
    threading.Thread(target=answers, daemon=True).start()
    PIPE["proc"] = proc
    return proc


# ---- Claude's voice: ElevenLabs when it's set up, else Kokoro (tts_server.py), started on first use and kept loaded.
TTS = {"proc": None, "lock": threading.Lock(), "next": 0, "count": threading.Lock()}
KOKORO_DIR = os.path.join(MODELS_DIR, "kokoro")


TTS_READY = {}

# ElevenLabs: the key lives in the macOS Keychain (`security add-generic-password -s show-and-tell -a elevenlabs -w`)
# and only ever goes from here to api.elevenlabs.io; the page never sees it. The voice ID isn't a secret: it's in
# ~/.show-and-tell/elevenlabs.json ({"voice_id": "...", "model_id": "...", "voice_settings": {"stability": 0.3,
# "style": 0.5, ...}}) or SHOW_AND_TELL_ELEVENLABS_VOICE.
ELEVEN = {"key": None, "lock": threading.Lock(), "cache": {}, "failed": 0.0, "warned": False, "no_context": set()}
ELEVEN_CONFIG = os.path.join(TOOLS_DIR, "elevenlabs.json")
ELEVEN_RATE = 24000  # pcm_24000: 16-bit mono, wrapped in WAV here so /api/tts still returns WAV


def eleven_config():
    """{voice_id, model_id, url} when ElevenLabs is set up, else None. Off in tests unless they point it at a fake."""
    if os.environ.get("SHOW_AND_TELL_NO_TTS") or os.environ.get("SHOW_AND_TELL_NO_ELEVENLABS"):
        return None
    url = os.environ.get("SHOW_AND_TELL_ELEVENLABS_URL") or ""
    if os.environ.get("SHOW_AND_TELL_TEST") and not url:
        return None
    cfg = {}
    try:  # (tests never read your settings: only their env, or what they saved through the panel)
        if not os.environ.get("SHOW_AND_TELL_TEST"):
            with open(ELEVEN_CONFIG) as f:
                cfg = json.load(f) or {}
        else:
            cfg = dict(ELEVEN.get("test_cfg") or {})
    except (OSError, ValueError):
        pass
    if cfg.get("enabled") is False:  # switched off in the Voice panel: the built-in voice speaks
        return None
    voice = os.environ.get("SHOW_AND_TELL_ELEVENLABS_VOICE") or cfg.get("voice_id") or ""
    if not re.fullmatch(r"[A-Za-z0-9]{8,40}", voice):
        return None
    model = os.environ.get("SHOW_AND_TELL_ELEVENLABS_MODEL") or cfg.get("model_id") or "eleven_flash_v2_5"
    settings = {k: v for k, v in (cfg.get("voice_settings") or {}).items()
                if k in ("stability", "similarity_boost", "style", "use_speaker_boost")}
    return {"voice_id": voice, "model_id": model, "settings": settings,
            "url": (url or "https://api.elevenlabs.io").rstrip("/")}


def eleven_key():
    """The API key: from the Keychain (read once, kept in memory), or ELEVENLABS_API_KEY. Never logged."""
    if ELEVEN["key"]:
        return ELEVEN["key"]
    if ELEVEN.get("removed"):
        return None
    key = os.environ.get("ELEVENLABS_API_KEY") or ""
    if not key and sys.platform == "darwin" and not os.environ.get("SHOW_AND_TELL_TEST"):  # tests never touch your Keychain
        try:
            r = subprocess.run(["security", "find-generic-password", "-s", "show-and-tell", "-a", "elevenlabs", "-w"],
                               capture_output=True, text=True, timeout=10)
            key = r.stdout.strip() if r.returncode == 0 else ""
        except (OSError, subprocess.SubprocessError):
            key = ""
    ELEVEN["key"] = key or None
    return ELEVEN["key"]


def eleven_ready():
    return bool(eleven_config() and eleven_key())


KEY_RE = re.compile(r"[A-Za-z0-9_\-]{10,200}")


def eleven_store_key(key):
    """Save the API key in the Keychain (tests: in memory only). The key goes to `security` on stdin, never on its
    command line, so it doesn't show in the process list. Returns an error string, or None."""
    if not KEY_RE.fullmatch(key or ""):
        return "That doesn't look like an ElevenLabs API key."
    if not os.environ.get("SHOW_AND_TELL_TEST"):
        if sys.platform != "darwin":
            return "Saving the key needs the macOS Keychain. Set ELEVENLABS_API_KEY instead."
        r = subprocess.run(["security", "-i"], input=f'add-generic-password -U -s show-and-tell -a elevenlabs -w "{key}"\n',
                           capture_output=True, text=True, timeout=15)
        if r.returncode != 0 or "error" in (r.stderr or "").lower():
            return "The Keychain didn't accept the key."
    ELEVEN.update(key=key, failed=0.0)
    ELEVEN["no_context"].clear()
    return None


def eleven_remove_key():
    if not os.environ.get("SHOW_AND_TELL_TEST") and sys.platform == "darwin":
        subprocess.run(["security", "delete-generic-password", "-s", "show-and-tell", "-a", "elevenlabs"],
                       capture_output=True, timeout=15)
    ELEVEN["key"] = None
    ELEVEN["removed"] = True  # don't fall back to the env key in this session either


def eleven_settings():
    """What the Voice panel shows. Never the key itself: only whether one is saved."""
    cfg = {}
    try:
        if not os.environ.get("SHOW_AND_TELL_TEST"):
            with open(ELEVEN_CONFIG) as f:
                cfg = json.load(f) or {}
    except (OSError, ValueError):
        pass
    if os.environ.get("SHOW_AND_TELL_TEST"):
        cfg = ELEVEN.get("test_cfg") or {}
    return {"keySaved": bool(eleven_key()), "voice_id": cfg.get("voice_id") or "",
            "model_id": cfg.get("model_id") or "eleven_v4", "enabled": cfg.get("enabled") is not False,
            "voice": voice_name()}


def eleven_save_settings(voice_id, model_id, enabled=True):
    voice_id, model_id = (voice_id or "").strip(), (model_id or "").strip()
    if voice_id and not re.fullmatch(r"[A-Za-z0-9]{8,40}", voice_id):
        return "That doesn't look like a voice ID."
    if not re.fullmatch(r"[a-z0-9_]{3,40}", model_id or "x"):
        return "That doesn't look like a model ID."
    if os.environ.get("SHOW_AND_TELL_TEST"):
        ELEVEN["test_cfg"] = {"voice_id": voice_id, "model_id": model_id, "enabled": bool(enabled)}
        return None
    cfg = {}
    try:
        with open(ELEVEN_CONFIG) as f:
            cfg = json.load(f) or {}
    except (OSError, ValueError):
        pass
    cfg.update(voice_id=voice_id, model_id=model_id or "eleven_v4", enabled=bool(enabled))
    os.makedirs(os.path.dirname(ELEVEN_CONFIG), exist_ok=True)
    with open(ELEVEN_CONFIG, "w") as f:
        json.dump(cfg, f, indent=2)
    ELEVEN["failed"] = 0.0
    return None


def eleven_request(cfg, key, text, speed, prev, nxt):
    body = {"text": text, "model_id": cfg["model_id"], "voice_settings": {**cfg["settings"], "speed": speed}}
    if prev:
        body["previous_text"] = prev  # the sentences around this one, so it's spoken as part of the reply
    if nxt:
        body["next_text"] = nxt
    req = urllib.request.Request(
        f"{cfg['url']}/v1/text-to-speech/{cfg['voice_id']}?output_format=pcm_{ELEVEN_RATE}",
        data=json.dumps(body).encode(),
        headers={"xi-api-key": key, "Content-Type": "application/json", "Accept": "audio/pcm"}, method="POST")
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read()


def eleven_say(text, speed, out, prev="", nxt=""):
    """One sentence through ElevenLabs into a WAV at `out`, with the sentences before and after it as context so
    the reply keeps its flow. Cached by voice, model, settings, speed, text and context, so replaying a reply or
    re-running a demo doesn't pay twice. Returns `out`, or None (the caller falls back to Kokoro)."""
    cfg, key = eleven_config(), eleven_key()
    if not cfg or not key or time.time() - ELEVEN["failed"] < 60:  # after a failure, Kokoro for a minute
        return None
    speed = max(0.7, min(1.2, float(speed or 1.0)))
    if cfg["model_id"] in ELEVEN["no_context"]:
        prev = nxt = ""
    ck = (cfg["voice_id"], cfg["model_id"], json.dumps(cfg["settings"], sort_keys=True), round(speed, 2), text, prev, nxt)
    pcm = ELEVEN["cache"].get(ck)
    if pcm is None:
        try:
            try:
                pcm = eleven_request(cfg, key, text, speed, prev, nxt)
            except urllib.error.HTTPError as e:
                if e.code not in (400, 422) or not (prev or nxt):
                    raise
                ELEVEN["no_context"].add(cfg["model_id"])  # this model doesn't take context: plain sentences
                log(f"ElevenLabs {cfg['model_id']} doesn't take context ({e.code}); sending sentences alone")
                pcm = eleven_request(cfg, key, text, speed, "", "")
        except urllib.error.HTTPError as e:
            ELEVEN["failed"] = time.time()
            if e.code == 401:
                ELEVEN["key"] = None  # read the Keychain again next time, in case the key was replaced
            log(f"ElevenLabs said {e.code}; using Kokoro for now")
            return None
        except (OSError, ValueError) as e:
            ELEVEN["failed"] = time.time()
            log(f"ElevenLabs didn't answer ({type(e).__name__}); using Kokoro for now")
            return None
        if len(pcm) < 2:
            return None
        if len(ELEVEN["cache"]) > 400:
            ELEVEN["cache"].clear()
        ELEVEN["cache"][ck] = pcm
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(ELEVEN_RATE)
        w.writeframes(pcm[: len(pcm) // 2 * 2])
    return out


def voice_name():
    """Which voice speaks for Claude: 'elevenlabs', 'kokoro', or '' (the page uses the Mac's voices)."""
    return "elevenlabs" if eleven_ready() else "kokoro" if tts_ok() else ""


def tts_ok():
    """Kokoro is installed (setup.sh) and its model is downloaded. Otherwise the page uses the Mac's voices."""
    if os.environ.get("SHOW_AND_TELL_NO_TTS") or not os.path.exists(VENV_PY):
        return False
    if not all(os.path.isfile(os.path.join(KOKORO_DIR, f)) for f in ("kokoro-v1.0.int8.onnx", "voices-v1.0.bin")):
        return False
    return bool(glob.glob(os.path.join(os.path.dirname(os.path.dirname(VENV_PY)), "lib", "python*", "site-packages", "kokoro_onnx")))


def tts_out():
    with TTS["count"]:
        TTS["next"] += 1
        n = TTS["next"]
    d = os.path.join(CTX.get("dir") or tempfile.gettempdir(), "voice")
    os.makedirs(d, exist_ok=True)
    return os.path.join(d, f"{n:04d}.wav")


def tts_say(text, voice="", speed=1.05, prev="", nxt=""):
    """One sentence to a WAV file: ElevenLabs when it's set up, else (or when it fails) the warm Kokoro worker
    (jobs run one at a time). Returns its path."""
    return tts_speak(text, voice, speed, prev, nxt)[0]


def tts_speak(text, voice="", speed=1.05, prev="", nxt=""):
    """tts_say, plus which voice spoke ('elevenlabs' or 'kokoro'), so the Voice panel's Test can tell."""
    if eleven_config():
        out = tts_out()
        if eleven_say(text, speed, out, prev, nxt):
            return out, "elevenlabs"
    return tts_kokoro(text, voice, speed), "kokoro"


def tts_kokoro(text, voice, speed):
    if not tts_ok():
        return None
    with TTS["lock"]:
        proc = TTS["proc"]
        if not proc or proc.poll() is not None:
            proc = TTS["proc"] = subprocess.Popen([VENV_PY, os.path.join(HERE, "tts_server.py")], stdin=subprocess.PIPE,
                                                  stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, bufsize=1,
                                                  env=dict(os.environ, SHOW_AND_TELL_MODELS=MODELS_DIR))
            if json.loads(proc.stdout.readline() or "{}").get("ready") is not True:
                TTS["proc"] = None
                return None
        out = tts_out()
        proc.stdin.write(json.dumps({"id": os.path.basename(out), "text": text, "voice": voice, "speed": speed, "out": out}) + "\n")
        proc.stdin.flush()
        res = json.loads(proc.stdout.readline() or "{}")
        return res.get("path")


def pipeline_send(job, wait=None):
    """Send a job to the warm pipeline. With wait (seconds), return its answer, else None."""
    with PIPE["lock"]:
        proc = PIPE["proc"]
        if not proc or proc.poll() is not None:
            proc = pipeline_start()
            if not proc:
                return None
        w = None
        if wait:
            w = PIPE["waiters"][job["id"]] = {"event": threading.Event(), "res": None}
        try:
            proc.stdin.write(json.dumps(job) + "\n")
            proc.stdin.flush()
        except OSError as e:
            log(f"Clip pipeline failed ({e})")
            proc.kill()
            return None
    if w:
        w["event"].wait(wait)
        return w["res"]
    return None


def pipeline_run(mid, args):
    """Screenshots + transcript for a clip on the warm pipeline. Returns prompt.md's path, or None to fall back."""
    res = pipeline_send({"id": mid, "args": args}, wait=600)
    if res is None:
        return None
    if res.get("error"):
        raise RuntimeError(res["error"])
    return res["prompt"]


def shots_start(m):
    """Find the clip's screenshots while it records (pipeline_server's LiveShots)."""
    pipeline_send({"id": f"s{m['id']}", "op": "shots_start", "video": os.path.join(m["dir"], "screen.mkv" if m.get("native") else "screen.webm"),
                   "out": m["dir"], "threshold": _opt("--threshold"), "mask": _opt("--mask"),
                   "max_width": _opt("--max-width")})
    m["_shots"] = True


def process_clip(m):
    out_dir = m["dir"]
    try:
        update(m["id"], state="processing", step="Finishing up")
        # The live screenshots and the live transcript finish while the video is combined: all
        # three only have the last second or so left to do.
        shots, heard, side = {}, {}, []
        transcript = os.path.join(out_dir, "transcript.json")
        if m.pop("_shots", None):
            side.append(threading.Thread(target=lambda: shots.update(
                pipeline_send({"id": f"s{m['id']}", "op": "shots_finish"}, wait=120) or {})))
        live = m.pop("_live", None)
        if live:
            side.append(threading.Thread(target=lambda: heard.update(ok=live.finish(transcript))))
        for t in side:
            t.start()
        has_audio = compose(out_dir)
        for t in side:
            t.join()
        update(m["id"], step="Saving screenshots")
        py = VENV_PY if os.path.exists(VENV_PY) else sys.executable
        args = [os.path.join(out_dir, "screen.mp4"), "--out", out_dir]
        if has_audio:
            # Whisper reads the mic recording directly; the mixed recording.mp4 has the same voice.
            mic = os.path.join(out_dir, "mic.webm")
            args += ["--audio", mic if "audio" in probe_streams(mic) else os.path.join(out_dir, "recording.mp4")]
        events = os.path.join(out_dir, "events.jsonl")
        if m.get("t0") and m.get("surface") == "monitor" and os.path.exists(events):
            args += ["--events", events, "--t0", str(m["t0"])]
        args += CTX["extra"]
        for name in ("camera.mkv", "camera.webm"):  # the iPhone (bridge) or the Mac's camera (page)
            cam_file = os.path.join(out_dir, name)
            if os.path.exists(cam_file) and os.path.getsize(cam_file) > 0:
                args += ["--camera", cam_file]
                break
        if shots.get("live_shots"):
            args += ["--live-shots", shots["live_shots"], "--samples", shots["samples"]]
        elif shots.get("error"):
            log(f"Live screenshots failed (message {m['id']}): {shots['error']}; finding them now")
        if heard.get("ok") and has_audio:
            args += ["--transcript", transcript]
        prompt = pipeline_run(m["id"], args)
        if not prompt:
            res = subprocess.run([py, os.path.join(HERE, "process_video.py")] + args, capture_output=True, text=True)
            if res.returncode != 0:
                raise RuntimeError(res.stderr[-1500:] or "process_video.py failed")
            prompt = res.stdout.strip().splitlines()[-1]
        segments, frames = [], []
        try:
            with open(os.path.join(out_dir, "transcript.json")) as f:
                segments = [{"start": s["start"], "text": s["text"].strip()} for s in json.load(f)["segments"]]
            with open(os.path.join(out_dir, "frames.json")) as f:
                frames = json.load(f)
        except (OSError, ValueError, KeyError):
            pass
        thumb = os.path.join(out_dir, frames[len(frames) // 2]["file"]) if frames else None
        update(m["id"], state="ready", step="", prompt=prompt, transcript=segments, shots=len(frames), thumb=thumb)
        log(f"Message {m['id']} ready: {prompt}")
    except Exception as e:  # shown in the thread
        update(m["id"], state="error", step="", error=str(e))
        log(f"Message {m['id']} failed: {e}")


def worker():
    while True:
        m = WORK.get()
        if m is None:
            return
        process_clip(m)


def new_message(**fields):
    """Create a user message with its own folder. Call with LOCK held."""
    mid = S["next_id"]
    S["next_id"] += 1
    d = os.path.join(CTX["dir"], f"msg-{mid:02d}")
    os.makedirs(d, exist_ok=True)
    m = {"id": mid, "role": "user", "dir": d, "created": time.time()} | fields
    S["messages"].append(m)
    return m


PUBLIC = ("id", "role", "kind", "state", "step", "error", "text", "duration", "transcript", "shots", "created", "stop", "take",
          "output", "code", "steps")
RUN_TIMEOUT = 10 * 60
RUN_OUTPUT_MAX = 20000


# ---------------------------------------------------------------- saved things
# Only what the user saves (☆ Save on the page, or record.py --save) is kept: a copy of the page and
# the files it links to by relative path, plus meta.json. Live URLs are kept as a link.
ASSET_RE = re.compile(r"""(?:src|href)\s*=\s*["']([^"'#?]+)["']""", re.I)


def saved_list():
    items = []
    for d in sorted(os.listdir(SAVED_DIR)) if os.path.isdir(SAVED_DIR) else []:
        try:
            with open(os.path.join(SAVED_DIR, d, "meta.json")) as f:
                m = json.load(f)
            items.append({k: m.get(k) for k in ("id", "title", "saved", "url", "file")})
        except (OSError, ValueError):
            continue
    return sorted(items, key=lambda m: m.get("saved") or 0, reverse=True)


def save_item(title, path=None, url=None):
    """Copy a page (and its relative assets) into the saved library. Returns the new item."""
    title = (title or "").strip()[:80]
    if url:
        title = title or url
    else:
        path = os.path.realpath(path)
        if not os.path.isfile(path):
            raise ValueError(f"no such file: {path}")
        title = title or os.path.splitext(os.path.basename(path))[0].replace("-", " ").replace("_", " ").title()
    slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:40] or "page"
    sid = f"{slug}-{int(time.time())}"
    d = os.path.join(SAVED_DIR, sid)
    os.makedirs(d, exist_ok=True)
    meta = {"id": sid, "title": title, "saved": time.time()}
    if url:
        meta["url"] = url
    else:
        src_dir, name = os.path.dirname(path), os.path.basename(path)
        shutil.copy2(path, os.path.join(d, name))
        meta["file"] = name
        if name.lower().endswith((".html", ".htm")):
            try:
                text = open(path, encoding="utf-8", errors="replace").read()
            except OSError:
                text = ""
            for rel in set(ASSET_RE.findall(text)):
                if re.match(r"^([a-z]+:|/|\.\.)", rel, re.I):
                    continue  # absolute, a URL, the kit (/kit.js), or outside the page's folder
                a = os.path.realpath(os.path.join(src_dir, rel))
                if a.startswith(src_dir + os.sep) and os.path.isfile(a) and os.path.getsize(a) < 50 * 1024 * 1024:
                    os.makedirs(os.path.dirname(os.path.join(d, rel)), exist_ok=True)
                    shutil.copy2(a, os.path.join(d, rel))
    with open(os.path.join(d, "meta.json"), "w") as f:
        json.dump(meta, f)
    return meta


# Slash commands the page answers itself. Only these exact names leave the shell path, so a
# command that merely starts with "/" (a path such as /bin/ls) still runs as typed.
SLASH_LOCAL = {"/cost": [sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), "session_cost.py")]}


def run_slash(m):
    """Play on a `/cost` block: run the page's own script for it and hand the output to Claude."""
    prompt = os.path.join(m["dir"], "prompt.md")
    cmd = list(SLASH_LOCAL[m["text"].split()[0]])
    with LOCK:
        sid = S.get("claude_session")
    if sid:
        cmd += ["--session", sid]  # the session that last listened, not the one that started the page
    try:
        p = subprocess.run(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                           stderr=subprocess.STDOUT, timeout=60)
        out, code = p.stdout.decode("utf-8", "replace"), p.returncode
    except (OSError, subprocess.TimeoutExpired) as e:
        out, code = str(e), -1
    with open(prompt, "w") as f:
        f.write(f"# Slash command run from the chat\n\nThe user pressed play on `{m['text']}`. The page ran it "
                "itself (from this session's transcript); the output is already in the thread. Don't run it again: "
                "reply in a line or two only if something needs saying.\n\n"
                f"Exit code: {code}\n\nOutput:\n\n```\n{out.rstrip()}\n```\n")
    with LOCK:
        m.update(output=out, code=code, prompt=prompt, state="ready")


def run_command(m):
    """Run a command typed as `!cmd` in the chat, then hand the result to Claude like any other message."""
    if m["text"].split()[:1] and m["text"].split()[0] in SLASH_LOCAL:
        return run_slash(m)
    try:
        p = subprocess.run([os.environ.get("SHELL", "/bin/zsh"), "-lc", m["text"]], cwd=os.path.expanduser("~"),
                           stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                           timeout=RUN_TIMEOUT)
        out, code = p.stdout.decode("utf-8", "replace"), p.returncode
    except subprocess.TimeoutExpired as e:
        out, code = (e.stdout or b"").decode("utf-8", "replace") + f"\n[stopped after {RUN_TIMEOUT // 60} minutes]", -1
    except OSError as e:
        out, code = str(e), -1
    if len(out) > RUN_OUTPUT_MAX:
        out = "[...earlier output cut]\n" + out[-RUN_OUTPUT_MAX:]
    prompt = os.path.join(m["dir"], "prompt.md")
    with open(prompt, "w") as f:
        f.write("# Command run from the chat\n\nThe user ran this shell command themselves from the video conversation page "
                f"(in their home folder). It has already run; you don't need to run it again.\n\n```\n$ {m['text']}\n```\n\n"
                f"Exit code: {code}\n\nOutput:\n\n```\n{out.rstrip()}\n```\n")
    with LOCK:
        m.update(output=out, code=code, prompt=prompt, state="ready")



def setup_line():
    """The user's setup as the page last reported it (/api/ui-state), in one line for a prompt."""
    u = S.get("ui") or {}
    if not u:
        return ""
    bits = ["screen shared" if u.get("shared") else "screen not shared",
            "recording a clip" if u.get("recording") else None,
            "a demo take is recording" if u.get("take") else None,
            "camera on" + (f" ({u['camera']})" if u.get("camera") else "") if u.get("cameraOn") else "camera off",
            "replies read aloud (keep them short and speakable)" if u.get("voice") else None,
            "focus mode" if u.get("focus") else None,
            f"drawing ({u['marking']})" if u.get("marking") else None,
            f"Canvas: “{u['canvas']}”" if u.get("canvas") else "Canvas empty",
            f"Canvas controls: {u['knobs']}" if u.get("knobs") and u.get("canvas") else None]
    return "; ".join(b for b in bits if b)


EDIT_NOTE = ("> **Quick edit (⌥E):** the user held ⌥E, pointed at something and said the change. Make it in their\n"
             "> code now: the ↳ lines name the element and often its source file. Don't build a Canvas page or ask\n"
             "> first unless it's truly ambiguous. Reply in one line (what changed, `file:line`); their app reloads.\n\n")


def add_setup(m):
    """Read the room before answering: add the user's setup to a prompt as it's handed to Claude (once).
    A quick-edit clip (⌥E) also gets its instructions at the top."""
    if m.get("edit") and not m.get("_edit_note") and m.get("prompt"):
        m["_edit_note"] = True
        try:
            body = open(m["prompt"]).read()
            open(m["prompt"], "w").write(EDIT_NOTE + body)
        except OSError:
            pass
    line = setup_line()
    if not line or m.get("_setup") or not m.get("prompt") or m.get("kind") == "note":  # not on "you cleared" notes
        return
    m["_setup"] = True
    try:
        with open(m["prompt"], "a") as f:
            f.write(f"\n---\n**Their setup when this was sent:** {line}. Fit your answer to it (e.g. a step that\n"
                    "needs the menu while they're recording won't work until they stop). `record.py --ui snapshot` shows more.\n")
    except OSError:
        pass


def public_state():
    msgs = []
    # A clip that is still recording belongs at the bottom: it takes its place in
    # the thread when it is sent, not when it was started.
    order = [m for m in S["messages"] if m.get("state") != "recording"] + \
            [m for m in S["messages"] if m.get("state") == "recording"]
    for m in order:
        if m.get("hidden"):
            continue
        p = {k: m[k] for k in PUBLIC if k in m}
        p["thumb"] = bool(m.get("thumb"))
        p["video"] = m.get("kind") == "video" and (m.get("demo") or m.get("state") in ("ready", "claimed", "answered", "saved"))
        msgs.append(p)
    c = S["canvas"]
    return {"messages": msgs, "status": S["status"], "progress": S["progress"], "ended": S["ended"],
            "canvas": {"version": c["version"], "title": c["title"], "url": c.get("url"),
                       **({"kind": "openui"} if str(c.get("file", "")).endswith(".oui") else {})} if c else None,
            "points": S["points"],
            "claudeListening": time.time() - S["claude_seen"] < 4,
            "claudeAway": time.time() - S["claude_seen"] > CLAUDE_AWAY,
            "hotkey": S.get("hotkey") or 0, "spotlight": S.get("spotlight"), "editKey": S.get("editKey"),
            "voice": TTS_READY.get("ok") or ""}


def end_session():
    with LOCK:
        if S["ended"]:
            return
        S["ended"] = True
        for m in S["messages"]:
            stop_overlay(m)
    log("Conversation ended.")
    camera_stop()
    screen_stop()
    for proc in (PIPE["proc"], WHISPER["proc"]):
        if proc and proc.poll() is None:
            proc.terminate()
    threading.Timer(4.0, CTX["server"].shutdown).start()  # long enough for the page and `wait` to notice


# ---------------------------------------------------------------- HTTP

class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def _send(self, code, body, ctype="application/json", headers=None):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def _file(self, path, ctype, download=None):
        """Serve a file, with Range support so <video> can seek. download= names it as an attachment."""
        if not path or not os.path.exists(path):
            return self._send(404, {"error": "not found"})
        size = os.path.getsize(path)
        start, end = 0, size - 1
        rng = self.headers.get("Range", "")
        code = 200
        if rng.startswith("bytes="):
            a, _, b = rng[6:].split(",")[0].partition("-")
            try:
                if a:
                    start, end = int(a), (int(b) if b else size - 1)
                else:
                    start = max(0, size - int(b))
                end = min(end, size - 1)
                code = 206
            except ValueError:
                pass
        if start > end:
            return self._send(416, b"", "text/plain", {"Content-Range": f"bytes */{size}"})
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        if download:
            self.send_header("Content-Disposition", f'attachment; filename="{download}"')
        self.send_header("Content-Length", str(end - start + 1))
        if code == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        with open(path, "rb") as f:
            f.seek(start)
            left = end - start + 1
            while left > 0:
                chunk = f.read(min(1 << 16, left))
                if not chunk:
                    break
                try:
                    self.wfile.write(chunk)
                except (BrokenPipeError, ConnectionResetError):
                    return
                left -= len(chunk)

    def _msg(self, query):
        try:
            mid = int(parse_qs(query).get("id", [""])[0])
        except ValueError:
            return None
        return next((m for m in S["messages"] if m["id"] == mid), None)

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        url = urlparse(self.path)
        path = url.path
        if path in ("/", "/index.html"):
            # The Vue app (recorder/dist, built from recorder/app), or straight from Vite in dev.
            if UI == "dev":  # the app straight from Vite's dev server (npm run dev): hot reload keeps the screen share
                vite = os.environ.get("SHOW_AND_TELL_VITE") or "http://localhost:5173"
                with open(os.path.join(RECORDER_DIR, "app", "index.html"), encoding="utf-8") as f:
                    html = f.read().replace('<script type="module" src="/src/main.ts"></script>',
                                            f'<script type="module" src="{vite}/@vite/client"></script><script type="module" src="{vite}/src/main.ts"></script>')
                return self._send(200, html.encode(), "text/html; charset=utf-8")
            page = os.path.join(RECORDER_DIR, "dist", "index.html")
            with open(page, "rb") as f:
                return self._send(200, f.read(), "text/html; charset=utf-8")
        if path.startswith("/assets/"):
            base = os.path.realpath(os.path.join(RECORDER_DIR, "dist", "assets"))
            full = os.path.realpath(os.path.join(base, urllib.parse.unquote(path[len("/assets/"):])))
            if not full.startswith(base + os.sep) or not os.path.isfile(full):
                return self._send(404, {"error": "not found"})
            ctype = "text/javascript" if full.endswith(".js") else (mimetypes.guess_type(full)[0] or "application/octet-stream")
            if ctype.startswith("text/") or ctype.endswith("json"):
                ctype += "; charset=utf-8"
            return self._file(full, ctype)
        if path == "/settings":
            return self._send(200, load_settings())
        if path == "/api/screens":
            return self._send(200, screen_list())
        if path == "/api/screen/default":
            # The source picked last time, shared again at once (zero clicks), if it's still there.
            if not FAKE_SCREEN and (not SCREEN_APP or not os.path.isdir(SCREEN_APP)):
                return self._send(200, {"none": "no screen bridge"})
            with SCREEN["lock"]:
                live = SCREEN["url"] and {"url": SCREEN["url"], "name": (SCREEN["source"] or {}).get("name"), "kind": (SCREEN["source"] or {}).get("kind")}
            if live:
                return self._send(200, live)
            try:
                with open(CAPTURE_PATH) as f:
                    src = json.load(f).get("native")
            except (OSError, ValueError):
                src = None
            if not src:
                return self._send(200, {"none": "nothing picked yet"})
            return self._send(200, fake_screen_start(src) if FAKE_SCREEN else screen_start(src))
        if TEST_HOOKS and path == "/api/test/fake-screen.mjpg":
            self.send_response(200)
            self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            try:
                i = 0
                while not S["ended"]:
                    j = FAKE_FRAMES[i % len(FAKE_FRAMES)] if FAKE_FRAMES else b""
                    self.wfile.write(b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: " + str(len(j)).encode() + b"\r\n\r\n" + j + b"\r\n")
                    self.wfile.flush()
                    i += 1
                    time.sleep(1 / 15)
            except OSError:
                pass
            return
        if path == "/api/ping":
            takes = sum(1 for t in TAKES.values() if not t["ready"] and time.time() - t.get("last", t["created"]) < 15)
            return self._send(200, {"ok": True, "pid": os.getpid(), "pageSeen": S["page_seen"], "pagePolled": S.get("page_polled", False),
                                    "takes": takes, "ended": S["ended"],
                                    "recording": any(m.get("state") == "recording" for m in S["messages"]), **({"relaunched": S.get("relaunched", 0)} if TEST_HOOKS else {})})
        if path == "/api/saved":
            return self._send(200, {"items": saved_list()})
        if path == "/api/state":
            with LOCK:
                S["page_seen"] = time.time()
                S["page_left"] = None
                S["page_polled"] = True
                return self._send(200, public_state())
        if path == "/api/events":
            # Push instead of poll: the state as server-sent events, sent the moment it changes (checked in
            # process every 50 ms, so it costs no requests). A connected page counts as seen.
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True
            last, beat, page_sig, gen = None, time.time(), None, -1
            with LOCK:  # a page (re)connecting is back: undo a "closing" from its reload
                S["page_seen"], S["page_left"], S["page_polled"] = time.time(), None, True
            try:
                while True:
                    with LOCK.quiet():
                        if not S["page_left"]:  # once the page said it's closing, let the watchdog end it
                            S["page_seen"] = time.time()
                        gen = LOCK.gen
                        now = json.dumps(public_state())
                        ended = S["ended"]
                        c = S["canvas"] or {}
                    if now != last:
                        self.wfile.write(b"data: " + now.encode() + b"\n\n")
                        self.wfile.flush()
                        last, beat = now, time.time()
                    # The Canvas page's own text, the moment its file changes (Claude streaming or editing
                    # it): the page draws from this instead of re-reading the file every 300 ms.
                    if True:
                        f = os.path.join(c["dir"], c["file"]) if c.get("dir") else None
                        ver = c.get("version")
                    if f:
                        try:
                            st = os.stat(f)
                            sig = (ver, st.st_mtime_ns, st.st_size)
                            if sig != page_sig and st.st_size < 2_000_000:
                                with open(f, encoding="utf-8", errors="replace") as fh:
                                    text = fh.read()
                                payload = json.dumps({"version": ver, "text": text})
                                self.wfile.write(b"event: page\ndata: " + payload.encode() + b"\n\n")
                                self.wfile.flush()
                                page_sig, beat = sig, time.time()
                        except OSError:
                            pass
                    elif time.time() - beat > 5:  # keep it alive, and notice a closed page within seconds
                        self.wfile.write(b": ping\n\n"); self.wfile.flush(); beat = time.time()
                    if ended:
                        return
                    # Wait for a change instead of checking every 50 ms; canvas_watch() turns a write to
                    # the Canvas file into one. (A change made outside the lock shows within 0.5 s.)
                    LOCK.wait_change(gen, 0.5)
            except (BrokenPipeError, ConnectionResetError, OSError):
                return
        if path == "/claude-spark.png":
            # The official Claude spark, read from the Claude desktop app if it's installed. It isn't
            # copied into this repo; without the app the page keeps its own drawn spark.
            for f in ("/Applications/Claude.app/Contents/Resources/TrayIconTemplate@3x.png",
                      "/Applications/Claude.app/Contents/Resources/TrayIconTemplate@2x.png"):
                if os.path.exists(f):
                    return self._file(f, "image/png")
            return self._send(404, {"error": "Claude app not found"})
        if path.startswith("/vendor/"):
            # Third-party code shipped with the recorder (Quickdraw, MIT): files under recorder/vendor only.
            base = os.path.realpath(os.path.join(RECORDER_DIR, "vendor"))
            full = os.path.realpath(os.path.join(base, urllib.parse.unquote(path[len("/vendor/"):])))
            if not full.startswith(base + os.sep) or not os.path.isfile(full):
                return self._send(404, {"error": "not found"})
            ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
            if full.endswith(".js"):
                ctype = "text/javascript"
            if ctype.startswith("text/"):
                ctype += "; charset=utf-8"
            return self._file(full, ctype)
        if path == "/kit.js":
            with open(os.path.join(RECORDER_DIR, "canvas-kit.js"), "rb") as f:
                return self._send(200, f.read(), "text/javascript; charset=utf-8")
        if path.startswith("/canvas/"):
            # Pages Claude made for the Canvas tab: files inside the folder it pointed at, nothing else.
            c = S["canvas"]
            if not c or "dir" not in c:
                return self._send(404, {"error": "no canvas"})
            rel = urllib.parse.unquote(path[len("/canvas/"):]) or c["file"]
            full = os.path.realpath(os.path.join(c["dir"], rel))
            if not full.startswith(c["dir"] + os.sep) or not os.path.isfile(full):
                return self._send(404, {"error": "not found"})
            ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
            if ctype.startswith("text/") or ctype.endswith(("+xml", "javascript", "json")):
                ctype += "; charset=utf-8"
            return self._file(full, ctype)
        if path == "/media/take":
            # A long demo recorded alongside the clips; download= saves it with a dated name.
            t = TAKES.get(parse_qs(url.query).get("id", [""])[0])
            if not t or not t.get("ready"):
                return self._send(404, {"error": "not ready"})
            name = "show-and-tell-demo-" + time.strftime("%Y-%m-%d-%H%M", time.localtime(t["created"])) + ".mp4"
            return self._file(os.path.join(t["dir"], "recording.mp4"), "video/mp4",
                              name if parse_qs(url.query).get("download") else None)
        if path == "/api/tts":
            # One sentence in Claude's voice (ElevenLabs or Kokoro), as WAV. 404 when neither is set up: the page
            # then uses the Mac's voices. Only for this page: ElevenLabs costs money, so other sites mustn't be able
            # to spend it (the custom header fails their CORS preflight; the Host check stops DNS rebinding).
            host = (self.headers.get("Host") or "").rsplit(":", 1)[0]
            if self.headers.get("X-Show-And-Tell") != "1" or host not in ("localhost", "127.0.0.1"):
                return self._send(403, {"error": "forbidden"})
            q = parse_qs(url.query)
            text = (q.get("text", [""])[0] or "").strip()[:600]
            if not text or not voice_name():
                return self._send(404, {"error": "no voice"})
            out, engine = tts_speak(text, q.get("voice", [""])[0][:20], float(q.get("speed", ["1.05"])[0] or 1.05),
                                    (q.get("prev", [""])[0] or "").strip()[-600:], (q.get("next", [""])[0] or "").strip()[:600])
            if not out or not os.path.isfile(out):
                return self._send(503, {"error": "the voice didn't answer"})
            with open(out, "rb") as f:
                data = f.read()
            try:
                os.remove(out)
            except OSError:
                pass
            return self._send(200, data, "audio/wav", {"X-Voice": engine})
        if path in ("/media/thumb", "/media/video"):
            m = self._msg(url.query)
            if not m:
                return self._send(404, {"error": "not found"})
            if path == "/media/thumb":
                return self._file(m.get("thumb"), "image/jpeg")
            name = None
            if parse_qs(url.query).get("download"):
                name = "show-and-tell-" + time.strftime("%Y-%m-%d-%H%M", time.localtime(m.get("created") or time.time())) + ".mp4"
            return self._file(os.path.join(m["dir"], "recording.mp4"), "video/mp4", name)
        self._send(404, {"error": "not found"})

    def do_POST(self):
        url = urlparse(self.path)
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else b""
        path = url.path
        if path == "/settings":
            try:
                save_settings(body)
            except (OSError, ValueError) as e:
                return self._send(400, {"error": str(e)})
            return self._send(200, {"ok": True})
        if path == "/api/bye":
            # The page is closing (or reloading). The watchdog ends the session
            # unless the page polls again within CLOSE_GRACE seconds.
            with LOCK:
                S["page_left"] = time.time()
            return self._send(200, {"ok": True})
        if S["ended"]:
            return self._send(410, {"error": "conversation ended"})

        if path == "/api/markup":
            # The user drew on the Canvas (Quickdraw) and sent it. Same guard as /api/run: it
            # screenshots this window through Chrome.
            host = (self.headers.get("Host") or "").rsplit(":", 1)[0]
            if self.headers.get("X-Show-And-Tell") != "1" or host not in ("localhost", "127.0.0.1"):
                return self._send(403, {"error": "forbidden"})
            try:
                req = json.loads(body or b"{}")
            except ValueError:
                return self._send(400, {"error": "bad request"})
            return self._send(200, markup_message(req))
        if path in ("/api/camera/start", "/api/camera/stop", "/api/camera/list"):
            host = (self.headers.get("Host") or "").rsplit(":", 1)[0]
            if self.headers.get("X-Show-And-Tell") != "1" or host not in ("localhost", "127.0.0.1"):
                return self._send(403, {"error": "forbidden"})
            if path == "/api/camera/stop":
                camera_stop()
                return self._send(200, {"ok": True})
            if path == "/api/camera/list":  # the iPhone(s) the bridge can reach (Chrome lists the rest)
                try:
                    cams = json.loads(subprocess.run([CAMERA_BIN, "--list"], capture_output=True, text=True,
                                                     timeout=10).stdout or "[]") if os.path.exists(CAMERA_BIN) else []
                except (OSError, ValueError, subprocess.TimeoutExpired):
                    cams = []
                return self._send(200, {"phones": [c["name"] for c in cams if c.get("iphone")]})
            return self._send(200, camera_start())

        # --- from the page
        if path == "/api/clip":
            with LOCK:
                m = new_message(kind="video", state="recording")
                if parse_qs(url.query).get("mode", [""])[0] == "edit":
                    m["edit"] = True
                if parse_qs(url.query).get("native", [""])[0] == "1":
                    m["native"] = True  # the screen comes from the screen bridge, recorded here
            start_overlay(m)
            if m.get("native"):
                screen_rec_start(m)
            camera_rec_start(m)
            if whisper_ok():
                m["_live"] = Live(m)
            shots_start(m)
            return self._send(200, {"id": m["id"], "overlay": "_overlay" in m})
        if path == "/api/take/start":
            # A demo take: one long recording of the screen and your voice that keeps going while
            # you record and send clips. It never goes to Claude; it's yours to download.
            with LOCK:
                tid = f"take-{len(TAKES) + 1:02d}"
                d = os.path.join(CTX["dir"], tid)
                os.makedirs(d, exist_ok=True)
                TAKES[tid] = {"dir": d, "created": time.time(), "ready": False}
            if parse_qs(url.query).get("native", [""])[0] == "1":
                screen_rec_start(TAKES[tid])  # the screen bridge's picture, recorded here as screen.mkv
            return self._send(200, {"id": tid})
        if path == "/api/take/chunk":
            q = parse_qs(url.query)
            t, kind = TAKES.get(q.get("id", [""])[0]), q.get("kind", [""])[0]
            if not t or t["ready"] or kind not in ("screen", "mic"):
                return self._send(400, {"error": "bad chunk"})
            with open(os.path.join(t["dir"], f"{kind}.webm"), "ab") as f:
                f.write(body)
            t["last"] = time.time()  # a take is "running" while its chunks keep arriving
            return self._send(200, {"ok": True})
        if path == "/api/take/stop":
            tid = parse_qs(url.query).get("id", [""])[0]
            t = TAKES.get(tid)
            if not t:
                return self._send(404, {"error": "no take"})
            screen_rec_stop(t)
            try:
                compose(t["dir"])
            except Exception as e:
                return self._send(500, {"error": str(e)})
            t["ready"] = True
            # It lands in the conversation as your own video, state "saved": shown and downloadable,
            # never delivered to Claude.
            dur = (json.loads(body or b"{}").get("duration") or 0)
            with LOCK:
                m = new_message(kind="video", state="saved", take=True, duration=dur)
            shutil.move(os.path.join(t["dir"], "recording.mp4"), os.path.join(m["dir"], "recording.mp4"))
            thumb = os.path.join(m["dir"], "thumb.jpg")
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", str(max(0.0, dur / 2)), "-i", os.path.join(m["dir"], "recording.mp4"),
                            "-frames:v", "1", "-vf", "scale=640:-2", thumb], capture_output=True)
            if os.path.exists(thumb):
                m["thumb"] = thumb
            log(f"Demo take {tid} added to the conversation as message {m['id']}")
            return self._send(200, {"id": m["id"]})
        if path == "/api/chunk":
            kind = parse_qs(url.query).get("kind", [""])[0]
            m = self._msg(url.query)
            if kind not in ("screen", "mic", "cam", "camera") or not m or m.get("state") != "recording":
                return self._send(400, {"error": "bad chunk"})
            with open(os.path.join(m["dir"], f"{kind}.webm"), "ab") as f:
                f.write(body)
            return self._send(200, {"ok": True})
        if path == "/api/finish":
            m = self._msg(url.query)
            if not m or m.get("state") != "recording":
                return self._send(409, {"error": "not recording"})
            stop_overlay(m)
            camera_rec_stop(m)
            screen_rec_stop(m)
            try:
                info = json.loads(body or b"{}")
                duration = float(info.get("duration") or 0)
                t0 = float(info.get("t0") or 0)
                surface = str(info.get("surface") or "")
            except (ValueError, AttributeError, TypeError):
                duration, t0, surface = 0, 0, ""
            update(m["id"], state="queued", step="Waiting to process", duration=duration, t0=t0, surface=surface, stop=False)
            with LOCK:  # it was sent now, so it goes after anything that happened while it recorded
                S["messages"].remove(m)
                S["messages"].append(m)
            WORK.put(m)
            return self._send(200, {"ok": True})
        if path == "/api/discard":
            m = self._msg(url.query)
            if m and m.get("state") == "recording":
                stop_overlay(m)
                camera_rec_stop(m)
                screen_rec_stop(m)
                if m.get("_live"):
                    m.pop("_live").stop.set()
                if m.pop("_shots", None):
                    pipeline_send({"id": f"s{m['id']}", "op": "shots_cancel"})
                with LOCK:
                    S["messages"].remove(m)
                shutil.rmtree(m["dir"], ignore_errors=True)
            return self._send(200, {"ok": True})
        if path == "/api/toast":
            # Page notices show in the screen's bottom-left corner; the page shows its own if this fails.
            text = str(json.loads(body or b"{}").get("text") or "").strip()[:120]
            return self._send(200, {"overlay": bool(text) and status_overlay("toast " + text)})
        if path == "/api/screen/start":
            # Share a picked screen or window through the screen bridge (no relaunch, no Chrome picker).
            src = json.loads(body or b"{}")
            src = {"kind": "window" if src.get("kind") == "window" else "display", "id": int(src.get("id") or 0), "name": str(src.get("name") or "")[:120]}
            return self._send(200, fake_screen_start(src) if FAKE_SCREEN else screen_start(src))
        if path == "/api/screen/settings":
            # The page can't open System Settings itself: Privacy & Security > Screen Recording.
            if sys.platform == "darwin" and not TEST_HOOKS:
                subprocess.run(["open", "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"], capture_output=True)
            return self._send(200, {"ok": True})
        if path == "/api/screen/stop":
            screen_stop()
            return self._send(200, {"ok": True})
        if path == "/api/change-screen":
            # "Change screen": relaunch the recorder's Chrome with the picker, so the user can choose.
            CTX["pick"] = True
            threading.Thread(target=relaunch_chrome, args=(f"http://localhost:{CTX['port']}/",), daemon=True).start()
            return self._send(200, {"ok": True})
        if path == "/api/capture-source":
            # What the user just shared becomes the default, until they change it again.
            req = json.loads(body or b"{}")
            label, surface = str(req.get("label") or ""), str(req.get("surface") or "")
            name = None
            if surface == "monitor":
                name = "Entire screen"
            elif surface == "window" and label.startswith("window:") and os.path.exists(OVERLAY_BIN):
                wid = label.split(":")[1]
                try:
                    name = subprocess.run([OVERLAY_BIN, "--window-title", wid], capture_output=True, text=True,
                                          timeout=3).stdout.strip() or None
                except (OSError, subprocess.TimeoutExpired):
                    name = None
            was_picking = CTX.pop("pick", False)
            if name:
                write_json(CAPTURE_PATH, {"source": name})
            return self._send(200, {"ok": True, "default": name, "picked": was_picking})
        if path == "/api/countdown":
            # The page asks for the 3-2-1 across the whole screen; it shows its own if this fails.
            return self._send(200, {"overlay": status_overlay("countdown 3")})
        if path == "/api/text":
            text = (json.loads(body or b"{}").get("text") or "").strip()
            if not text:
                return self._send(400, {"error": "empty"})
            with LOCK:
                m = new_message(kind="text", state="ready", text=text)
                prompt = os.path.join(m["dir"], "prompt.md")
                with open(prompt, "w") as f:
                    f.write("# Typed message\n\nThe user typed this in the video conversation page:\n\n"
                            + "\n".join("> " + line for line in text.splitlines()) + "\n")
                m["prompt"] = prompt
            return self._send(200, {"id": m["id"]})
        if path == "/api/voice-settings":
            # The Voice panel: read or save the ElevenLabs settings. The key can be saved or removed but never read
            # back. Only for this page (custom header + Host check, like /api/run): it handles a secret.
            host = (self.headers.get("Host") or "").rsplit(":", 1)[0]
            if self.headers.get("X-Show-And-Tell") != "1" or host not in ("localhost", "127.0.0.1"):
                return self._send(403, {"error": "forbidden"})
            req = json.loads(body or b"{}")
            err = None
            if req.get("removeKey"):
                eleven_remove_key()
            elif req.get("key"):
                ELEVEN.pop("removed", None)
                err = eleven_store_key(str(req["key"]).strip())
            if not err and ("voice_id" in req or "model_id" in req or "enabled" in req):
                cur = eleven_settings()
                err = eleven_save_settings(req.get("voice_id", cur["voice_id"]), req.get("model_id", cur["model_id"]),
                                           req.get("enabled", cur["enabled"]))
            TTS_READY["ok"] = voice_name()
            with LOCK:
                pass  # the page's state stream picks up the new voice
            return self._send(400 if err else 200, {**eleven_settings(), **({"error": err} if err else {})})
        if path == "/api/run":
            # Runs a shell command, so only for this page: a custom header makes other
            # sites' requests fail the CORS preflight, and the Host check stops DNS rebinding.
            host = (self.headers.get("Host") or "").rsplit(":", 1)[0]
            if self.headers.get("X-Show-And-Tell") != "1" or host not in ("localhost", "127.0.0.1"):
                return self._send(403, {"error": "forbidden"})
            cmd = (json.loads(body or b"{}").get("command") or "").strip()
            if not cmd:
                return self._send(400, {"error": "empty"})
            with LOCK:
                m = new_message(kind="command", state="running", text=cmd)
            threading.Thread(target=run_command, args=(m,), daemon=True).start()
            return self._send(200, {"id": m["id"]})
        if path == "/api/clear":
            # Start fresh without ending: empty the thread (and delete its clips) and the Canvas.
            # Claude gets a note so it knows the slate is clean.
            with LOCK:
                if any(m.get("state") == "recording" for m in S["messages"]):
                    return self._send(409, {"error": "a clip is recording"})
                for m in S["messages"]:
                    stop_overlay(m)
                    if m.get("dir"):
                        shutil.rmtree(m["dir"], ignore_errors=True)
                S["messages"] = []
                S["canvas"] = None
                S["points"] = {"version": S["points"]["version"] + 1, "marks": []}
                S["status"] = ""
                S["progress"] = []
                note = new_message(kind="note", state="ready", hidden=True)
                prompt = os.path.join(note["dir"], "prompt.md")
                with open(prompt, "w") as f:
                    f.write("# The user cleared the conversation\n\nThey clicked **Clear** in the recorder: the thread, "
                            "its clips and the Canvas are empty now. Treat what follows as a fresh start; don't refer "
                            "to the earlier messages or Canvas pages unless the user brings them up. No reply needed.\n")
                note["prompt"] = prompt
            return self._send(200, {"ok": True})
        if path == "/api/end":
            end_session()
            return self._send(200, {"ok": True})

        # --- from Claude Code
        if path == "/api/claim":
            req = json.loads(body or b"{}")
            sid = str(req.get("claude_session") or "")
            # Long-poll: with "wait", hold the request until a message is ready (or the time is up), so
            # the listener hears about it at once instead of checking once a second.
            deadline = time.time() + max(0.0, min(float(req.get("wait") or 0), 30.0))
            gen = 0
            while True:
                with LOCK.quiet():
                    gen = LOCK.gen
                    if S["ended"]:
                        return self._send(410, {"error": "conversation ended"})
                    S["claude_seen"] = time.time()
                    if re.fullmatch(r"[\w-]{8,80}", sid):
                        S["claude_session"] = sid  # the Claude Code session listening now (for /cost)
                    ready = [m for m in S["messages"] if m["role"] == "user" and m.get("state") == "ready"]
                    drafts = [m for m in S["messages"] if req.get("drafts") and m.get("state") == "recording"
                              and m.get("draft") and not m.get("draft_sent")]
                    for m in drafts:
                        m["draft_sent"] = True
                    if drafts or ready:
                        LOCK.changed()
                    if drafts and not ready:
                        return self._send(200, {"prompts": [m["draft"] for m in drafts], "drafts": True})
                    if ready or time.time() >= deadline:
                        for m in ready:
                            add_setup(m)
                            m["state"] = "answered" if m.get("hidden") else "claimed"  # notes need no reply
                        if ready:
                            S["status"] = ""
                        return self._send(200, {"prompts": [m["prompt"] for m in ready]})
                LOCK.wait_change(gen, max(0.05, min(1.0, deadline - time.time())))
        if path == "/api/reply":
            req = json.loads(body or b"{}")
            text = (req.get("text") or "").strip()
            video = req.get("video")  # a clip Claude recorded (Claude shows you back)
            if not text:
                return self._send(400, {"error": "empty"})
            interim = bool(req.get("interim"))  # "reply first, then build": I'm still working after this
            with LOCK:
                if not interim:
                    for m in S["messages"]:
                        if m.get("state") == "claimed":
                            m["state"] = "answered"
                mid = S["next_id"]
                S["next_id"] += 1
                msg = {"id": mid, "role": "claude", "text": text, "created": time.time()}
                if video and os.path.isfile(video):
                    d = os.path.join(CTX["dir"], f"msg-{mid:02d}")
                    os.makedirs(d, exist_ok=True)
                    shutil.copy(video, os.path.join(d, "recording.mp4"))
                    msg.update(dir=d, kind="video", demo=True)
                if not interim and S["progress"]:  # the turn's steps go with the reply that ends it
                    msg["steps"], S["progress"] = S["progress"], []
                S["messages"].append(msg)
                if not interim:
                    S["status"] = ""
            preview = re.sub(r"[*_`#>\[\]]", "", text.strip().splitlines()[0])[:90]
            threading.Thread(target=status_overlay, args=("toast New reply · " + preview,), daemon=True).start()
            return self._send(200, {"ok": True, "pageOpen": time.time() - S["page_seen"] < 10})
        if path.startswith("/api/saved/"):
            # Copies and deletes files, so only this page and record.py: same check as /api/run.
            host = (self.headers.get("Host") or "").rsplit(":", 1)[0]
            if self.headers.get("X-Show-And-Tell") != "1" or host not in ("localhost", "127.0.0.1"):
                return self._send(403, {"error": "forbidden"})
            req = json.loads(body or b"{}")
            sid = os.path.basename(str(req.get("id") or ""))
            if path == "/api/saved/save":
                try:
                    if req.get("path"):
                        meta = save_item(req.get("title"), path=req["path"])
                    else:
                        with LOCK:
                            c = dict(S["canvas"] or {})
                        if not c:
                            return self._send(400, {"error": "nothing on the Canvas"})
                        meta = save_item(req.get("title") or c.get("title"), path=None if c.get("url") else os.path.join(c["dir"], c["file"]), url=c.get("url"))
                except (ValueError, OSError) as e:
                    return self._send(400, {"error": str(e)})
                threading.Thread(target=status_overlay, args=("toast Saved · " + meta["title"],), daemon=True).start()
                return self._send(200, meta)
            d = os.path.join(SAVED_DIR, sid)
            if not sid or not os.path.isfile(os.path.join(d, "meta.json")):
                return self._send(404, {"error": "no such saved thing"})
            if path == "/api/saved/delete":
                shutil.rmtree(d, ignore_errors=True)
                return self._send(200, {"ok": True})
            if path == "/api/saved/open":
                with open(os.path.join(d, "meta.json")) as f:
                    meta = json.load(f)
                canvas = {"url": meta["url"]} if meta.get("url") else {"dir": d, "file": meta["file"]}
                with LOCK:
                    v = (S["canvas"] or {}).get("version", 0) + 1
                    S["canvas"] = canvas | {"title": meta.get("title", ""), "version": v}
                return self._send(200, {"ok": True, "version": v})
            return self._send(404, {"error": "unknown"})
        if path == "/api/canvas":
            req = json.loads(body or b"{}")
            title = (req.get("title") or "").strip()[:80]
            target = (req.get("path") or "").strip()
            if target.startswith(("http://", "https://")):
                # A live page, such as the user's dev server. Never this server itself: the canvas
                # gets same-origin rights for URLs, which would let it call this API.
                u = urlparse(target)
                if u.hostname in ("localhost", "127.0.0.1") and (u.port or 80) == self.server.server_address[1]:
                    return self._send(400, {"error": "that's the recorder itself"})
                canvas = {"url": target}
            else:
                f = os.path.realpath(target)
                if not os.path.isfile(f):
                    return self._send(400, {"error": f"no such file: {f}"})
                canvas = {"dir": os.path.dirname(f), "file": os.path.basename(f)}
            with LOCK:
                v = (S["canvas"] or {}).get("version", 0) + 1
                S["canvas"] = canvas | {"title": title, "version": v}
            threading.Thread(target=status_overlay, args=("toast Canvas updated" + (f" · {title}" if title else ""),), daemon=True).start()
            return self._send(200, {"ok": True, "version": v})
        if path == "/api/point":
            # Claude pointing back: marks to draw on the stage. Each is either {"selector", "label"}
            # (an element in a Canvas page Claude wrote) or {"x", "y", "label"} (percent of the stage).
            marks = json.loads(body or b"{}").get("marks") or []
            if not isinstance(marks, list):
                return self._send(400, {"error": "marks must be a list"})
            clean = []
            for m in marks[:12]:
                if not isinstance(m, dict):
                    continue
                c = {"label": str(m.get("label") or "")[:120]}
                if m.get("selector"):
                    c["selector"] = str(m["selector"])[:300]
                elif isinstance(m.get("gx"), (int, float)) and isinstance(m.get("gy"), (int, float)):
                    c["gx"], c["gy"] = m["gx"], m["gy"]  # a screen point, e.g. replaying where the user clicked
                elif isinstance(m.get("x"), (int, float)) and isinstance(m.get("y"), (int, float)):
                    c["x"], c["y"] = max(0, min(100, m["x"])), max(0, min(100, m["y"]))
                else:
                    continue
                clean.append(c)
            with LOCK:
                S["points"] = {"version": S["points"]["version"] + 1, "marks": clean}
            if (S["canvas"] or {}).get("url"):
                # The Canvas is the user's own app: draw inside it through Chrome (kit.js isn't there).
                threading.Thread(target=cdp.draw_in_canvas, args=(f"http://localhost:{CTX['port']}", clean), daemon=True).start()
            return self._send(200, {"ok": True, "marks": len(clean)})
        if TEST_HOOKS and path == "/api/test/edit-key":  # stands in for ⌥E pressed or released
            edit_key(parse_qs(url.query).get("down", ["0"])[0] == "1")
            return self._send(200, {"ok": True})
        if TEST_HOOKS and path == "/api/test/hotkey":  # stands in for ⌥Space from the status overlay
            with LOCK:
                S["hotkey"] = (S.get("hotkey") or 0) + 1
            return self._send(200, {"ok": True, "hotkey": S["hotkey"]})
        if path == "/api/spotlight":
            # Show me where: the page rings the control with this label (anywhere in the page) and a note.
            req = json.loads(body or b"{}")
            with LOCK:
                v = (S.get("spotlight") or {}).get("version", 0) + 1
                S["spotlight"] = {"version": v, "label": str(req.get("label") or "")[:120], "note": str(req.get("note") or "")[:120]}
            return self._send(200, {"ok": True, "version": v})
        if path == "/api/ui-state":
            # What the page is doing (shared, recording, camera, read aloud, focus…): it goes into prompts.
            try:
                u = json.loads(body or b"{}")
            except ValueError:
                u = {}
            if isinstance(u, dict):
                with LOCK:
                    S["ui"] = {**(S.get("ui") or {}), **{k: u[k] for k in list(u)[:20] if isinstance(u[k], (str, bool, int, float, type(None)))}}
            return self._send(200, {"ok": True})
        if path == "/api/status":
            # Each status is also a step in the progress log the thread shows while Claude works (so a
            # long stretch of work reads as progress), handed to the reply that ends the turn.
            text = (json.loads(body or b"{}").get("text") or "").strip()[:200]
            with LOCK:
                S["status"] = text
                if text and (not S["progress"] or S["progress"][-1]["text"] != text):
                    S["progress"] = (S["progress"] + [{"t": time.time(), "text": text}])[-60:]
            return self._send(200, {"ok": True})
        self._send(404, {"error": "not found"})


def watchdog():
    while not S["ended"]:
        time.sleep(2)
        left = S["page_left"]
        if left and time.time() - left > CLOSE_GRACE:
            log("The page was closed; ending the conversation.")
            end_session()
        elif time.time() - S["page_seen"] > PAGE_GONE_AFTER:
            log("The page has been closed for a while; ending the conversation.")
            end_session()


def serve(args, extra):
    stamp = datetime.datetime.now().strftime("%Y-%m-%d_%H%M%S")
    out_dir = os.path.join(args.out_root, stamp)
    os.makedirs(out_dir, exist_ok=True)
    CTX.update(dir=out_dir, extra=extra)
    try:  # a fixed port keeps the same origin, so Chrome remembers the mic permission
        server = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    except OSError:
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.daemon_threads = True
    CTX["server"] = server
    port = CTX["port"] = server.server_address[1]
    threading.Thread(target=worker, daemon=True).start()

    def warm_up():  # whisper.cpp first; the pipeline only preloads faster-whisper without it
        whisper_start()
        pipeline_start()
        TTS_READY["ok"] = voice_name()
        if TTS_READY["ok"] == "kokoro":  # load Kokoro now, so the first spoken reply doesn't wait for it
            tts_say("Ready.")  # (ElevenLabs needs no warm-up; Kokoro starts on demand if it has to step in)
    threading.Thread(target=warm_up, daemon=True).start()
    threading.Thread(target=watchdog, daemon=True).start()
    def overlays():  # build first (it may have changed), then start the status overlay: it runs all
        build_overlay()  # session and owns the ⌥Space hotkey (and the glow while Claude works)
        status_overlay("idle")
    threading.Thread(target=overlays, daemon=True).start()
    threading.Thread(target=status_watch, daemon=True).start()
    threading.Thread(target=canvas_watch, daemon=True).start()
    write_json(SESSION_PATH, {"port": port, "pid": os.getpid(), "dir": out_dir, "cdp": cdp.PORT, "app": IN_APP})
    log(f"Conversation open at http://localhost:{port}/ saving to {out_dir}")
    try:
        server.serve_forever()
    finally:
        try:
            with open(SESSION_PATH) as f:
                if json.load(f).get("pid") == os.getpid():
                    os.remove(SESSION_PATH)
        except (OSError, ValueError):
            pass
        if not args.keep:
            shutil.rmtree(out_dir, ignore_errors=True)
            log(f"Deleted {out_dir}")


# ---------------------------------------------------------------- client side

def api(session, path, payload=None, timeout=5):
    req = urllib.request.Request(f"http://127.0.0.1:{session['port']}{path}",
                                 data=json.dumps(payload or {}).encode() if payload is not None else None,
                                 method="POST" if payload is not None else "GET", headers={"X-Show-And-Tell": "1"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read() or b"{}")


def live_session():
    try:
        with open(SESSION_PATH) as f:
            session = json.load(f)
        session["ping"] = api(session, "/api/ping", timeout=2)
        cdp.PORT = session.get("cdp") or cdp.PORT  # the app's window and the recorder's Chrome use different ones
        return session
    except (OSError, ValueError, urllib.error.URLError, TimeoutError, ConnectionError):
        return None


def start_session(args, extra):
    os.makedirs(HOME_DIR, exist_ok=True)
    cmd = [sys.executable, os.path.abspath(__file__), "--serve", "--out-root", args.out_root]
    if args.keep:
        cmd.append("--keep")
    if extra:
        cmd += ["--"] + extra
    logf = open(os.path.join(HOME_DIR, "session.log"), "a")
    subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=logf, stderr=logf, start_new_session=True)
    for _ in range(100):
        time.sleep(0.1)
        session = live_session()
        if session:
            return session
    sys.exit("The conversation server didn't start. See ~/.show-and-tell/session.log")


OPEN_CHROME_WINDOW = """
on run argv
    tell application "Google Chrome"
        set w to make new window
        set URL of active tab of w to item 1 of argv
        activate
    end tell
end run
"""

MAXIMIZE = """
tell application "Finder" to set b to bounds of window of desktop
tell application "Google Chrome" to set bounds of front window to b
"""

MAKE_FULLSCREEN = """
delay 0.6
tell application "System Events" to tell process "Google Chrome"
    set value of attribute "AXFullScreen" of front window to true
end tell
"""


# Which screen or window the recorder's Chrome shares without asking. Chrome picks the source
# whose title matches; when nothing matches (or while the user is choosing), it shows its picker.
CAPTURE_PATH = os.path.join(HOME_DIR, "capture.json")
PICK = "__show-the-picker__"


def capture_source():
    if CTX.get("pick"):
        return PICK
    try:
        with open(CAPTURE_PATH) as f:
            return json.load(f).get("source") or "Entire screen"
    except (OSError, ValueError):
        return "Entire screen"


def relaunch_chrome(url):
    """Quit the recorder's own Chrome (its profile only) and open the page again, so a new
    capture source takes effect. The open conversation survives: the page rejoins it."""
    if NO_BROWSER:
        S["relaunched"] = S.get("relaunched", 0) + 1  # the e2e tests check this instead
        return
    profile = f"--user-data-dir={os.path.join(HOME_DIR, 'chrome')}"
    out = subprocess.run(["ps", "-axo", "pid=,command="], capture_output=True, text=True).stdout
    for line in out.splitlines():
        pid, _, cmd = line.strip().partition(" ")
        if "MacOS/Google Chrome " in cmd and profile in cmd:
            try:
                os.kill(int(pid), 15)
            except (OSError, ValueError):
                pass
    time.sleep(2.5)
    open_page(url)


def open_page(url, app=IN_APP):
    """Open the recorder ready to record: a Chrome app window with its own profile, launched
    with a flag that picks the entire screen without the picker. The mic is asked for once;
    the profile and the fixed port keep that permission. Falls back to a normal Chrome
    window, then to the default browser."""
    if NO_BROWSER:
        return
    if app:
        subprocess.run(["open", "-b", APP_ID], capture_output=True)
        return
    if sys.platform == "darwin" and os.path.isdir(CHROME):
        r = subprocess.run(["open", "-na", CHROME, "--args",
                            f"--user-data-dir={os.path.join(HOME_DIR, 'chrome')}",
                            f"--app={url}?auto=1",
                            f"--auto-select-desktop-capture-source={capture_source()}",
                            # Lets the server ask this window what's under the pointer (cdp.py). Local
                            # only, and this profile is the recorder's own, with no sign-ins.
                            f"--remote-debugging-port={cdp.PORT}",
                            "--no-first-run", "--no-default-browser-check", "--start-fullscreen"],
                           capture_output=True, text=True)
        if r.returncode == 0:
            return
        log("Couldn't open the recorder app window; using a normal Chrome window. " + r.stderr.strip())
    if sys.platform == "darwin" and os.path.isdir(CHROME):
        r = subprocess.run(["osascript", "-e", OPEN_CHROME_WINDOW, url], capture_output=True, text=True)
        if r.returncode == 0:
            r = subprocess.run(["osascript", "-e", MAKE_FULLSCREEN], capture_output=True, text=True)
            if r.returncode != 0:
                subprocess.run(["osascript", "-e", MAXIMIZE], capture_output=True)
                log("Opened the page maximized. For true full screen, allow your terminal app in "
                    "System Settings > Privacy & Security > Accessibility.")
            return
    webbrowser.open(url)


def wait(args, extra):
    session = live_session()
    new = not session
    if new:
        if not shutil.which("ffmpeg"):
            sys.exit("ffmpeg not found. Install it with: brew install ffmpeg")
        session = start_session(args, extra)
        log(f"Started a conversation at http://localhost:{session['port']}/")
    url = f"http://localhost:{session['port']}/"
    if new and not args.no_open:
        # A window left over from the last conversation rejoins this one by itself; give it a moment.
        for _ in range(8):
            time.sleep(0.5)
            try:
                if api(session, "/api/ping", timeout=2).get("pagePolled"):
                    new = False
                    break
            except (urllib.error.URLError, TimeoutError, ConnectionError):
                pass
        else:
            session["ping"]["pageSeen"] = 0
    if not args.no_open and (new or time.time() - session["ping"].get("pageSeen", 0) > 8):
        open_page(url, bool(session.get("app")))  # first run, or the tab was closed
    log(f"Waiting for the next message at {url}")
    while True:
        try:
            # Tell the page which Claude Code session is listening, so /cost prices this one even
            # when the page outlives the session that started it.
            got = api(session, "/api/claim", {"claude_session": os.environ.get("CLAUDE_CODE_SESSION_ID", ""), "wait": 20,
                                              "drafts": not args.no_drafts}, timeout=30)
        except urllib.error.HTTPError as e:
            if e.code == 410:
                log("The user ended the conversation.")
                sys.exit(2)
            raise
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            log("The conversation has ended.")
            sys.exit(2)
        if got.get("prompts"):
            print("\n".join(got["prompts"]))
            return
        # (the server held the request until something arrived or 20 s passed: no sleep needed)


def has_voice(session):
    """Claude's voice (ElevenLabs or Kokoro) is up in this session, so demos can be narrated."""
    try:
        with urllib.request.urlopen(f"http://localhost:{session['port']}/api/state", timeout=5) as r:
            return bool(json.load(r).get("voice"))
    except (OSError, ValueError):
        return False


def has_audio(path):
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", path],
                       capture_output=True, text=True)
    return bool(r.stdout.strip())


def proof(path, before=False):
    """Every fix comes with a replay: drive the app, check what should now be true, and post the clip with a
    ✓/✗ checklist. With --before (run before changing anything) it records the old behaviour to pair with it."""
    session = live_session()
    if not session:
        sys.exit("No conversation is open.")
    import demo  # noqa: E402
    import hashlib
    with open(path) as f:
        spec = json.load(f)
    steps = spec.get("steps", [])
    keep = os.path.join(HOME_DIR, "proof", hashlib.sha1(os.path.abspath(path).encode()).hexdigest()[:12] + "-before.mp4")
    out = os.path.join(tempfile.mkdtemp(prefix="show-and-tell-proof-"), "after.mp4")
    os.makedirs(os.path.dirname(keep), exist_ok=True)
    checks = []
    narrate = spec.get("narrate", True) and has_voice(session)
    ok, info = demo.run(f"http://localhost:{session['port']}", steps, keep if before else out,
                        label="Before" if before else "After", checks=checks, narrate=narrate,
                        intro=(spec.get("before_intro") or "Here's how it works right now, before the fix.") if before
                        else (spec.get("after_intro") or "And here it is with the fix."),
                        outro="" if before else spec.get("outro", ""))
    if not ok:
        sys.exit(f"Proof run failed: {info}")
    if before:
        log(f"Recorded how it is now ({info}). Make the change, then run --proof {path} again.")
        return
    video = out
    paired = os.path.isfile(keep)
    narrated = paired and has_audio(keep) and has_audio(out)
    if narrated:  # narrated: before, then after (one voice at a time)
        both = os.path.join(os.path.dirname(out), "before-after.mp4")
        r = subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", keep, "-i", out, "-filter_complex",
                            "[0:v]scale=-2:720,setsar=1,fps=30[v0];[1:v]scale=-2:720,setsar=1,fps=30[v1];"
                            "[v0][0:a][v1][1:a]concat=n=2:v=1:a=1[v][a]", "-map", "[v]", "-map", "[a]",
                            "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
                            "-c:a", "aac", "-movflags", "+faststart", both], capture_output=True, text=True)
        if r.returncode == 0:  # measured like every clip: the halves end to end, picture and voice together
            import demo as _d
            dur = lambda f: float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f],
                                                 capture_output=True, text=True).stdout.strip() or 0)
            problem = _d.check_clip(both, dur(keep) + dur(out))
            if problem:
                sys.exit(f"The before/after clip came out wrong, so it wasn't posted: {problem}")
        if r.returncode == 0:
            video = both
        else:
            paired = narrated = False
        try:
            os.remove(keep)
        except OSError:
            pass
    elif paired:  # before | after, side by side, both scaled to the same height
        both = os.path.join(os.path.dirname(out), "before-after.mp4")
        r = subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", keep, "-i", out, "-filter_complex",
                            "[0:v]scale=-2:720,pad=iw+16:ih:0:0:color=0x0b0d12[a];[1:v]scale=-2:720[b];[a][b]hstack=inputs=2,"
                            "scale=trunc(iw/2)*2:trunc(ih/2)*2",
                            "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-movflags", "+faststart", both],
                           capture_output=True, text=True)
        if r.returncode == 0:
            video = both
        else:
            paired = False
        try:
            os.remove(keep)
        except OSError:
            pass
    passed = all(c["ok"] for c in checks)
    claim = spec.get("claim") or "the change"
    head = (f"**✓ Verified: {claim}**" if passed and checks else f"**✗ Not verified yet: {claim}**" if checks
            else f"**Replay: {claim}**")
    lines = [head, ""]
    if narrated:
        lines += ["Before, then after, narrated.", ""]
    elif paired:
        lines += ["Before on the left, after on the right.", ""]
    for c in checks:
        lines.append(f"- {'✓' if c['ok'] else '✗'} {c['what']}" + ("" if c["ok"] else
                     (" (not found)" if c["got"] is None else f" (it shows “{c['got']}”)")))
    if spec.get("reply"):
        lines += ["", spec["reply"]]
    api(session, "/api/reply", {"text": "\n".join(lines).strip(), "video": video})
    log(("All checks passed" if passed else "A check failed") + f" ({info}). Posted the proof clip.")
    if not passed:
        sys.exit(1)


def ui_eval(session, expr):
    ws = cdp.WS(cdp.recorder_page(f"http://localhost:{session['port']}"), timeout=10)
    try:
        r = ws.call("Runtime.evaluate", expression=f"(async () => JSON.stringify(await {expr}))()", awaitPromise=True, returnByValue=True)
    finally:
        ws.close()
    if "exceptionDetails" in r:
        raise RuntimeError(r["exceptionDetails"].get("exception", {}).get("description", "error").split("\n")[0])
    return json.loads(r["result"]["value"])


def ui_show(session, label, note=""):
    """Show me where: open whichever menu holds LABEL (one submenu deep too), then ring it in the page.
    Menus that turn out not to hold it are closed again."""
    low = label.lower()
    menus = lambda: [c for c in ui_eval(session, "window.__uiAgent.snapshot()") if c.get("component") == "menu"]
    def setopen(ref, v):
        ui_eval(session, "window.__uiAgent.act(" + json.dumps({"steps": [{"ref": ref, "action": "setOpen", "args": [v]}]}) + ")")
        time.sleep(0.25)
    def shown():  # is it a visible item of an open menu, or a control in its own right?
        return any(c.get("open") and any(low in b.lower() for b in (c.get("buttons") or [])) for c in menus())
    try:
        top = menus()
        if not shown() and not any(low == (c.get("label") or "").lower() for c in top):
            for m in [c for c in top if not c.get("open")]:
                setopen(m["ref"], True)
                if shown():
                    break
                found = False
                for sub in [c for c in menus() if not c.get("open")]:
                    setopen(sub["ref"], True)
                    if shown():
                        found = True
                        break
                    setopen(sub["ref"], False)
                if found:
                    break
                setopen(m["ref"], False)
    except Exception as e:  # the bridge didn't answer: ring it anyway if it's on screen
        log(f"(menus left as they are: {e})")
    api(session, "/api/spotlight", {"label": label, "note": note})
    print(f"Showing “{label}”" + (f": {note}" if note else ""))


def demo_act(session):
    """What a --demo step's "server" calls may do mid-take: what Claude does in a turn (a reply, a Canvas
    page, rings, a status line). A Canvas path is a file, made absolute like --canvas does."""
    allowed = {"/api/reply", "/api/canvas", "/api/point", "/api/status"}

    def act(path, payload):
        if path not in allowed:
            raise RuntimeError(f"a demo step can't post to {path}")
        if path == "/api/canvas" and payload.get("path") and not str(payload["path"]).startswith(("http://", "https://")):
            payload = {**payload, "path": os.path.abspath(payload["path"])}
        api(session, path, payload)
    return act


def post(path, text, **extra):
    session = live_session()
    if not session:
        sys.exit("No conversation is open.")
    try:
        res = api(session, path, {"text": text, **extra})
    except urllib.error.HTTPError as e:
        sys.exit(f"Not posted: {e.code} {e.read().decode(errors='replace')}")
    if path == "/api/reply" and not res.get("pageOpen"):
        log("Posted, but the page doesn't seem to be open. Run record.py again to reopen it.")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out-root", default=os.path.expanduser("~/.show-and-tell/recordings"))
    ap.add_argument("--no-open", action="store_true", help="don't open the browser automatically")
    ap.add_argument("--no-drafts", action="store_true", help="don't hand over a draft of a clip while it's still recording")
    ap.add_argument("--keep", action="store_true", help="keep the recordings when the conversation ends")
    ap.add_argument("--reply", metavar="TEXT", help='post a reply into the thread ("-" reads stdin)')
    ap.add_argument("--interim", action="store_true", help="with --reply: reply first, then keep working (the message stays 'on it')")
    ap.add_argument("--status", metavar="TEXT", help="show what you're working on")
    ap.add_argument("--canvas", metavar="FILE|URL", help="show an HTML page, an image, or a URL (like a dev server) in the Canvas tab")
    ap.add_argument("--title", default="", help="with --canvas or --save: a short title for it")
    ap.add_argument("--save", nargs="?", const="", metavar="FILE", help="keep a page in the saved library (⌘K on the page): FILE, or what's on the Canvas now")
    ap.add_argument("--demo", metavar="FILE", help='Claude shows you back: play {"steps": [...], "reply": "…"} in the Canvas, record it, post it')
    ap.add_argument("--point", metavar="JSON", help='draw rings on the stage: [{"selector": "#b", "label": "this"}] or [{"x": 40, "y": 60, "label": "…"}]; "[]" clears')
    ap.add_argument("--ui", nargs="+", metavar="ARG", help='operate the page\'s UI SDK components: "snapshot" lists them '
                    '(state and actions); "act \'[{"ref": "Camera", "action": "press"}]\'" runs steps')
    ap.add_argument("--end", action="store_true", help="end the conversation")
    ap.add_argument("--proof", metavar="FILE", help='prove a change works: play {"steps": [...with "expect" checks], "claim": "…"} '
                    'in the Canvas, record it, and post it with a ✓/✗ checklist (exits 1 if a check fails). '
                    'Run it with --before first, before changing anything, for a before/after clip side by side')
    ap.add_argument("--before", action="store_true", help="with --proof: record how it is now (kept, not posted)")
    ap.add_argument("--force", action="store_true", help="with --end: end even while a demo take is recording")
    ap.add_argument("--serve", action="store_true", help=argparse.SUPPRESS)
    ap.add_argument("extra", nargs=argparse.REMAINDER, help="args after -- go to process_video.py")
    args = ap.parse_args()
    extra = [a for a in args.extra if a != "--"]

    if args.serve:
        return serve(args, extra)
    if args.reply is not None:
        return post("/api/reply", sys.stdin.read() if args.reply == "-" else args.reply, **({"interim": True} if args.interim else {}))
    if args.status is not None:
        return post("/api/status", args.status)
    if args.demo:
        session = live_session()
        if not session:
            sys.exit("No conversation is open.")
        import demo  # noqa: E402
        with open(args.demo) as f:
            spec = json.load(f)
        out = os.path.join(tempfile.mkdtemp(prefix="show-and-tell-demo-"), "demo.mp4")
        ok, info = demo.run(f"http://localhost:{session['port']}", spec.get("steps", []), out,
                            narrate=spec.get("narrate", True) and has_voice(session),
                            intro=spec.get("intro", ""), outro=spec.get("outro", ""),
                            whole=spec.get("frame") == "app", captions=spec.get("captions"),
                            start_empty=spec.get("start") == "empty", act=demo_act(session))
        if not ok:
            sys.exit(f"Demo failed: {info}")
        api(session, "/api/reply", {"text": spec.get("reply") or "Here's how it goes:", "video": out})
        log(f"Posted the demo clip ({info}).")
        return
    if args.proof:
        return proof(args.proof, args.before)
    if args.ui:
        # UI SDK's agent bridge (recorder/app/src/agent.ts), reached through the recorder Chrome's DevTools:
        # components by name, changed through their own APIs (not simulated clicks).
        session = live_session()
        if not session:
            sys.exit("No conversation is open.")
        verb, rest = args.ui[0], args.ui[1:]
        if verb == "show" and rest:
            return ui_show(session, rest[0], rest[1] if len(rest) > 1 else "")
        if verb == "snapshot":
            expr = "window.__uiAgent.snapshot()"
        elif verb == "act" and rest:
            try:
                steps = json.loads(rest[0])
            except ValueError as e:
                sys.exit(f"--ui act needs JSON steps: {e}")
            expr = "window.__uiAgent.act(" + json.dumps({"steps": steps if isinstance(steps, list) else [steps]}) + ")"
        else:
            sys.exit('--ui snapshot, or --ui act \'[{"ref": "…", "action": "…", "args": […]}]\'')
        try:
            ws = cdp.WS(cdp.recorder_page(f"http://localhost:{session['port']}"), timeout=10)
            r = ws.call("Runtime.evaluate", expression=f"(async () => {{ if (!window.__uiAgent) throw new Error('no UI SDK bridge on this page (is it still loading?)'); return JSON.stringify(await {expr}); }})()",
                        awaitPromise=True, returnByValue=True)
            ws.close()
        except Exception as e:
            sys.exit(f"Couldn't reach the recorder page: {e}")
        if "exceptionDetails" in r:
            sys.exit("UI SDK said: " + r["exceptionDetails"].get("exception", {}).get("description", "error").split("\n")[0])
        print(json.dumps(json.loads(r["result"]["value"]), indent=1))
        return
    if args.point is not None:
        session = live_session()
        if not session:
            sys.exit("No conversation is open.")
        try:
            marks = json.loads(args.point)
        except ValueError as e:
            sys.exit(f"--point needs JSON: {e}")
        api(session, "/api/point", {"marks": marks})
        return
    if args.save is not None:
        if args.save:
            meta = save_item(args.title, path=os.path.abspath(args.save))  # works without a session
        else:
            session = live_session()
            if not session:
                sys.exit("No conversation is open.")
            try:
                meta = api(session, "/api/saved/save", {"title": args.title})
            except urllib.error.HTTPError as e:
                sys.exit(f"Not saved: {e.code} {e.read().decode(errors='replace')}")
        print(f"Saved: {meta['title']} ({os.path.join(SAVED_DIR, meta['id'])})")
        return
    if args.canvas:
        session = live_session()
        if not session:
            sys.exit("No conversation is open.")
        try:
            target = args.canvas if args.canvas.startswith(("http://", "https://")) else os.path.abspath(args.canvas)
            api(session, "/api/canvas", {"path": target, "title": args.title})
        except urllib.error.HTTPError as e:
            sys.exit(f"Not shown: {e.code} {e.read().decode(errors='replace')}")
        return
    if args.end:
        session = live_session()
        if session and not args.force and session["ping"].get("takes"):
            # Ending the server would cut a demo take short: refuse, so a restart waits for it.
            sys.exit("A demo take is recording. Not ending; wait for it to stop (or pass --force).")
        if session:
            api(session, "/api/end", {})
            for _ in range(100):  # wait for the server to shut down, so a new session doesn't find it
                time.sleep(0.1)
                if not live_session():
                    break
        return
    wait(args, extra)


if __name__ == "__main__":
    main()
