"""Claude shows you back: drive the app on the Canvas and record it as a clip.

Runs a list of steps in the Canvas (the user's app or a page Claude made) through
the recorder Chrome's DevTools port: a lime cursor glides to each target, real
mouse and keyboard input does the clicking and typing, a caption says what's
happening, and the Canvas is recorded (Page.startScreencast) into an mp4.

Steps (JSON list):
  {"say": "First, the filters"}                     caption only
  {"click": "<selector>", "say": "…"}               move there and click
  {"hover": "<selector>", "say": "…"}               move there
  {"type": "text", "into": "<selector>", "say": "…"} click the field and type
  {"key": "Enter"}                                  press a key
  {"wait": 800}                                     pause (ms)
  {"scroll": "<selector>"}                          bring it into view
  {"expect": "<selector>", "text": "…", "say": "…"} a check: the element is there (and shows that text);
                                                    passes show ✓ in the caption, fails ✗ (for --proof)

Narration: with narrate=True (and Claude's voice, Kokoro, set up), every caption is also spoken. The
lines are made before the run, each step lasts at least as long as its line, and the voice is mixed
into the clip's sound track at the moment the caption appears.

Used by `record.py --demo FILE.json` and `record.py --proof FILE.json`.
"""
import base64
import json
import re
import urllib.parse
import urllib.request
import wave
import os
import queue
import shutil
import subprocess
import tempfile
import threading
import time

import cdp

# Drawn inside the Canvas page (isolated world): the cursor, click ripple and caption.
PUPPET_JS = r"""(() => {
  if (window.__satPuppet) return true;
  const st = document.createElement('style');
  st.textContent = `
    #sat-cursor { position: fixed; left: 0; top: 0; z-index: 2147483647; pointer-events: none; width: 26px; height: 26px;
      transition: transform .7s cubic-bezier(.3,.1,.2,1); filter: drop-shadow(0 3px 6px rgba(0,0,0,.5)); }
    #sat-cap { position: absolute; left: 24px; top: 24px; width: max-content; max-width: 300px; background: #0b0d12; color: #fff;
      border: 1.5px solid #c4f141; border-radius: 12px; padding: 7px 12px; font: 600 14px system-ui, sans-serif;
      box-shadow: 0 8px 24px rgba(0,0,0,.45); opacity: 0; transition: opacity .25s; }
    #sat-cursor.flip #sat-cap { left: auto; right: 6px; }      /* near the right edge: caption on the left of the pointer */
    #sat-cursor.up #sat-cap { top: auto; bottom: 6px; }        /* near the bottom: caption above */
    #sat-cap b { color: #c4f141; }
    .sat-ripple { position: fixed; z-index: 2147483646; pointer-events: none; width: 16px; height: 16px; margin: -8px 0 0 -8px;
      border: 3px solid #c4f141; border-radius: 50%; animation: sat-rip .6s ease-out forwards; }
    @keyframes sat-rip { to { transform: scale(4); opacity: 0; } }
    .sat-key { position: fixed; z-index: 2147483647; pointer-events: none; display: flex; align-items: center; gap: 6px;
      padding: 6px 12px 6px 8px; border-radius: 10px; background: #c4f141; color: #0b0d12; font: 700 15px system-ui, sans-serif;
      box-shadow: 0 6px 0 #8fb52c, 0 10px 24px rgba(0,0,0,.45); animation: sat-key-in .9s cubic-bezier(.3,.1,.2,1) forwards; }
    .sat-key kbd { font: 700 13px ui-monospace, Menlo, monospace; background: #0b0d12; color: #c4f141; border-radius: 6px; padding: 2px 7px; }
    @keyframes sat-key-in { 0% { transform: translateY(6px) scale(.9); opacity: 0; } 15% { transform: none; opacity: 1; }
      30% { transform: translateY(4px); box-shadow: 0 2px 0 #8fb52c, 0 6px 16px rgba(0,0,0,.4); }
      45% { transform: none; } 80% { opacity: 1; } 100% { opacity: 0; } }
    .sat-flash { animation: sat-flash .9s ease-out; }
    @keyframes sat-flash { 0% { box-shadow: 0 0 0 0 rgba(196,241,65,.9); } 100% { box-shadow: 0 0 0 14px rgba(196,241,65,0); } }`;
  document.head.append(st);
  const c = document.createElement('div');
  c.id = 'sat-cursor';
  c.innerHTML = '<svg viewBox="0 0 24 24" width="26" height="26"><path d="M4 2l15 10-6.5 1.4L16 21l-3 1.3-3.4-7.6L4 19z" fill="#c4f141" stroke="#0b0d12" stroke-width="1.4" stroke-linejoin="round"/></svg>';
  c.style.transform = `translate(${innerWidth / 2}px, ${innerHeight / 2}px)`;
  const cap = document.createElement('div');
  cap.id = 'sat-cap';
  c.append(cap);
  document.body.append(c);
  window.__satPuppet = {
    x: innerWidth / 2, y: innerHeight / 2,
    place() {  // the caption rides with the cursor; flip it so it never leaves the page
      c.classList.toggle('flip', this.x + 24 + cap.offsetWidth > innerWidth - 12);
      c.classList.toggle('up', this.y + 24 + cap.offsetHeight > innerHeight - 12);
    },
    move(x, y) { this.x = x; this.y = y; c.style.transform = `translate(${x}px, ${y}px)`; this.place(); },
    say(text) { cap.textContent = text || ''; cap.style.opacity = text ? 1 : 0; this.place(); },
    ripple(x, y) { const r = document.createElement('div'); r.className = 'sat-ripple'; r.style.left = x + 'px'; r.style.top = y + 'px';
                   document.body.append(r); setTimeout(() => r.remove(), 700); },
    // Where the end of the typed text is in a text field, so the zoom and cursor can follow it.
    caret(sel) {
      const el = (sel && document.querySelector(sel)) || document.activeElement;
      if (!el || !('value' in el)) return null;
      const cs = getComputedStyle(el), r = el.getBoundingClientRect();
      const ctx = (this._m ||= document.createElement('canvas').getContext('2d'));
      ctx.font = cs.font;
      const pad = parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth);
      const x = Math.min(r.left + pad + ctx.measureText(el.value).width - el.scrollLeft, r.right - 6);
      return [x, r.top + r.height / 2];
    },
    // A key press shows as a keycap on the element it acts on, which flashes.
    key(label, glyph) {
      const el = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
      const host = el ? (el.closest('form') || el) : null;
      const r = host ? host.getBoundingClientRect() : { right: innerWidth / 2, top: innerHeight / 2, height: 0 };
      const k = document.createElement('div');
      k.className = 'sat-key';
      k.innerHTML = `<kbd>${glyph}</kbd>${label}`;
      k.style.left = Math.min(r.right - 10, innerWidth - 140) + 'px';
      k.style.top = Math.max(8, r.top - 46) + 'px';
      document.body.append(k);
      setTimeout(() => k.remove(), 950);
      if (host) { host.classList.remove('sat-flash'); void host.offsetWidth; host.classList.add('sat-flash'); }
    },
    rect(sel) { const el = document.querySelector(sel); if (!el) return null; el.scrollIntoView({ block: 'nearest' });
                const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; },
    done() { c.remove(); cap.remove(); delete window.__satPuppet; },
  };
  return true;
})()"""


class Session:
    """A DevTools connection that can wait on replies while screencast frames stream in."""

    def __init__(self, url):
        self.ws = cdp.WS(url, timeout=10)
        self.replies, self.lock, self.next_id = {}, threading.Lock(), 0
        self.send_lock = threading.Lock()  # frames from two threads must not interleave on the socket
        self.events = queue.Queue()
        self.alive = True
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        try:
            while self.alive:
                msg = json.loads(self.ws.recv())
                if "id" in msg:
                    with self.lock:
                        self.replies[msg["id"]] = msg
                else:
                    self.events.put(msg)
        except (OSError, ConnectionError, ValueError):
            self.alive = False

    def call(self, method, timeout=10, **params):
        with self.lock:
            self.next_id += 1
            mid = self.next_id
        self.send(json.dumps({"id": mid, "method": method, "params": params}))
        end = time.time() + timeout
        while time.time() < end:
            with self.lock:
                if mid in self.replies:
                    msg = self.replies.pop(mid)
                    if "error" in msg:
                        raise RuntimeError(msg["error"].get("message"))
                    return msg.get("result", {})
            time.sleep(0.01)
        raise TimeoutError(method)

    def send(self, text):
        with self.send_lock:
            self.ws.send(text)

    def close(self):
        self.alive = False
        self.ws.close()


def cdp_canvas_target(page_ws):
    """A Session on the out-of-process Canvas iframe of the page at page_ws, or None."""
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{cdp.PORT}/json", timeout=1) as r:
            targets = json.loads(r.read())
    except (OSError, ValueError):
        return None
    page_id = page_ws.rstrip("/").rsplit("/", 1)[-1]
    for t in targets:
        if t.get("type") == "iframe" and t.get("parentId") == page_id and t.get("webSocketDebuggerUrl"):
            return Session(t["webSocketDebuggerUrl"])
    return None


def spoken(text):
    """A line as it should sound: no ✓/✗ marks, numbering dots or arrows."""
    t = re.sub(r"^\s*\d+\s*·\s*", "", text or "")
    t = re.sub(r"[✓✗]", "", t).replace("·", ",").replace("→", " to ")
    return re.sub(r"\s{2,}", " ", t).strip()


class Voice:
    """Claude's voice for one recording: lines made through the server's /api/tts (Kokoro), cached, and
    remembered with the moment each was spoken so they can be mixed into the clip. Off without a voice."""

    def __init__(self, origin, on):
        self.origin, self.on = origin, on
        self.dir = tempfile.mkdtemp(prefix="show-and-tell-voice-") if on else None
        self.cache, self.said, self.until = {}, [], 0.0

    def line(self, text):
        text = spoken(text)
        if not self.on or not text:
            return None
        if text not in self.cache:
            try:
                with urllib.request.urlopen(f"{self.origin}/api/tts?voice=af_heart&text={urllib.parse.quote(text)}", timeout=30) as r:
                    data = r.read()
            except (OSError, ValueError):
                self.on = False  # no voice after all: a silent clip, as before
                return None
            path = os.path.join(self.dir, f"line-{len(self.cache):03d}.wav")
            with open(path, "wb") as f:
                f.write(data)
            with wave.open(path) as w:
                self.cache[text] = (path, w.getnframes() / float(w.getframerate()))
        return self.cache[text]

    def warm(self, texts):
        for t in texts:
            self.line(t)

    def say(self, text):
        """Speak now, and keep the step going until it's said."""
        got = self.line(text)
        if got:
            self.said.append((time.time(), got[0]))
            self.until = time.time() + got[1] + 0.35

    def wait(self):
        left = self.until - time.time()
        if left > 0:
            time.sleep(left)


def run(origin, steps, out_mp4, label="", checks=None, narrate=False, intro="", outro=""):
    """Play the steps in the Canvas and record it. Returns (ok, message).
    label prefixes every caption ("Before", "After"); each expect step's result is appended to checks.
    narrate: Claude talks you through it. Each step's "voice" is what's said (its "say" is only the
    caption; without a "voice", the caption is read). intro and outro are said at the start and end.
    A check says its "voice" when it passes, and what it actually saw when it doesn't."""
    checks = checks if checks is not None else []
    v = Voice(origin, narrate)
    # Written for the ear (any step has a "voice"): only those lines are said, and the captions stay quiet.
    # Otherwise (an older script) the captions are read.
    scripted = any(s.get("voice") for s in steps)
    line_for = lambda s: s.get("voice") or (None if scripted else s.get("say"))
    v.warm([intro, outro] + [line_for(s) for s in steps if not s.get("expect")])
    url = cdp.recorder_page(origin)
    if not url:
        return False, "The recorder window isn't reachable (is it open?)."
    if not shutil.which("ffmpeg"):
        return False, "ffmpeg is missing."
    s = Session(url)
    frames_dir = tempfile.mkdtemp(prefix="show-and-tell-demo-")
    frames, stop = [], threading.Event()
    fs = None
    try:
        s.call("Page.enable")
        geo = json.loads(s.call("Runtime.evaluate", returnByValue=True, expression=
            "(() => { const r = document.getElementById('canvas').getBoundingClientRect();"
            " return JSON.stringify([r.left, r.top, r.width, r.height, innerWidth, innerHeight]); })()")["result"]["value"])
        fx, fy, fw, fh, vw, vh = geo
        if s.call("Runtime.evaluate", returnByValue=True, expression="document.visibilityState")["result"].get("value") == "hidden":
            return False, ("The recorder window is hidden (minimized, or another tab or window covers it), and Chrome "
                           "sends no picture then. Ask the user to bring it to the front, then run it again.")
        # A clean stage: a video playing in the thread (or full screen) would end up in the clip, so
        # pause them and leave a video's full screen (the page's own, focus mode, stays).
        prep = s.call("Runtime.evaluate", returnByValue=True, expression="""(() => { let n = 0;
            document.querySelectorAll('video').forEach((v) => { if (!v.paused && !v.muted) { v.pause(); n++; } });
            const f = document.fullscreenElement, out = !!f && f !== document.documentElement;
            if (out) document.exitFullscreen(); return n + (out ? 100 : 0); })()""")["result"].get("value") or 0
        if prep >= 100:
            time.sleep(0.8)  # let the page come back from the video's full screen

        def interrupted():
            """Something took the stage away mid-take: the window hidden, or a video gone full screen."""
            st = s.call("Runtime.evaluate", returnByValue=True, expression=
                        "document.visibilityState + '|' + (document.fullscreenElement && document.fullscreenElement !== document.documentElement ? 'fs' : '')")
            vis, fs_el = (st["result"].get("value") or "|").split("|")
            if vis == "hidden":
                return "the recorder window was hidden partway through"
            if fs_el:
                return "a video went full screen partway through"
            return ""
        tree = s.call("Page.getFrameTree")["frameTree"]
        child = (tree.get("childFrames") or [None])[0]
        fs, ctx = s, None
        if child:
            ctx = s.call("Page.createIsolatedWorld", frameId=child["frame"]["id"], worldName="show-and-tell-demo")["executionContextId"]
        else:
            # The Canvas can run out of process (site isolation): talk to its own target instead.
            fs = cdp_canvas_target(url)
            if not fs:
                return False, "Nothing is on the Canvas."

        def js(expr):
            kw = {"contextId": ctx} if ctx else {}
            res = fs.call("Runtime.evaluate", returnByValue=True, awaitPromise=True, expression=expr, **kw)
            return res.get("result", {}).get("value")

        js(PUPPET_JS)

        # Record: collect screencast frames with their timestamps until we stop.
        def collect():
            while not stop.is_set() or not s.events.empty():
                try:
                    ev = s.events.get(timeout=0.2)
                except queue.Empty:
                    continue
                if ev.get("method") == "Page.screencastFrame":
                    p = ev["params"]
                    path = os.path.join(frames_dir, f"{len(frames):05d}.jpg")
                    with open(path, "wb") as f:
                        f.write(base64.b64decode(p["data"]))
                    # Chrome's capture time, and when we got it: mapped onto the narration's clock afterwards.
                    frames.append((p["metadata"]["timestamp"], path, time.time()))
                    try:
                        s.send(json.dumps({"id": 10**9 + len(frames), "method": "Page.screencastFrameAck",
                                              "params": {"sessionId": p["sessionId"]}}))
                    except OSError:
                        pass
        collector = threading.Thread(target=collect, daemon=True)
        collector.start()
        s.call("Page.startScreencast", format="jpeg", quality=82, everyNthFrame=1)
        time.sleep(0.6)

        def view(transform, x=None, y=None, secs=0.8):
            # Set the Canvas iframe's transform, easing in. The origin is set first and not animated,
            # so a zoom grows straight out of the pointer instead of sliding across the page.
            origin = f"{x}px {y}px" if x is not None else "50% 50%"
            expr = ("(() => { const f = document.getElementById('canvas'); "
                    f" f.style.transition = 'none'; f.style.transformOrigin = '{origin}'; void f.offsetWidth;"
                    f" f.style.transition = 'transform {secs}s cubic-bezier(.45,0,.2,1)';"
                    f" f.style.transform = '{transform}'; }})()")
            s.call("Runtime.evaluate", expression=expr)

        def zoom(on, x=0, y=0):
            # Zoom in on the pointer (the point stays where it is, so input coordinates still hold), then back out.
            view("scale(1.5)" if on else "none", x, y, 0.8 if on else 0.9)

        cx, cy = fw / 2, fh / 2
        def caption(text):
            return f"{label} · {text}" if label and text else text

        if intro:  # "Here's how it works right now…" over the label, before anything moves
            js(f"__satPuppet.say({json.dumps(label or intro)})")
            v.say(intro)
            v.wait()
        for step in steps:
            why = interrupted()
            if why:
                raise RuntimeError(f"stopped, {why}. Nothing was posted; run it again with the window in front")
            if step.get("expect"):
                sel, want = step["expect"], step.get("text")
                got = js(f"(() => {{ const el = document.querySelector({json.dumps(sel)}); if (!el) return null;"
                         " el.scrollIntoView({ block: 'nearest' }); return (el.innerText ?? el.value ?? el.textContent ?? '').trim(); })()")
                ok = got is not None and (want is None or str(want) in got)
                what = step.get("say") or (f"{sel} shows “{want}”" if want is not None else f"{sel} is there")
                checks.append({"what": what, "ok": ok, "got": None if got is None else got[:80]})
                pt = js(f"__satPuppet.rect({json.dumps(sel)})") if got is not None else None
                if pt:
                    cx, cy = pt
                    js(f"__satPuppet.move({cx}, {cy})")
                    time.sleep(0.8)
                    js(f"__satPuppet.ripple({cx}, {cy})")
                js(f"__satPuppet.say({json.dumps(caption(('✓ ' if ok else '✗ ') + what))})")
                if ok:
                    v.say(step.get("voice") or what)
                elif got is None:
                    v.say(step.get("voice_fail") or "Hmm. That part isn't on the page at all.")
                else:
                    v.say(step.get("voice_fail") or f"Hmm, not quite. It says {got[:60]}.")
                time.sleep(1.6)
                v.wait()
                continue
            if step.get("say") is not None:
                js(f"__satPuppet.say({json.dumps(caption(step['say']))})")
            if line_for(step):
                v.say(line_for(step))
            target = step.get("click") or step.get("hover") or step.get("into") or step.get("scroll")
            if target:
                pt = js(f"__satPuppet.rect({json.dumps(target)})")
                if not pt:
                    js(f"__satPuppet.say({json.dumps('(couldn’t find ' + target + ')')})")
                    time.sleep(1.2)
                    continue
                cx, cy = pt
                js(f"__satPuppet.move({cx}, {cy})")
                time.sleep(0.85)
                s.call("Input.dispatchMouseEvent", type="mouseMoved", x=fx + cx, y=fy + cy)
            zoomed = bool((step.get("click") or step.get("into")) and step.get("zoom", True))
            if zoomed:
                zx = cx
                if step.get("type") and step.get("into"):  # aim at the middle of where the text will go
                    span = js(f"(() => {{ const el = document.querySelector({json.dumps(step['into'])}); if (!el) return null;"
                              " const cs = getComputedStyle(el), r = el.getBoundingClientRect(), c = document.createElement('canvas').getContext('2d');"
                              f" c.font = cs.font; return [r.left + parseFloat(cs.paddingLeft), c.measureText({json.dumps(str(step['type']))}).width]; }})()")
                    if span:
                        zx = span[0] + span[1] / 2
                zoom(True, zx, cy)
                time.sleep(0.9)
            if step.get("click") or step.get("into"):
                for t in ("mousePressed", "mouseReleased"):
                    s.call("Input.dispatchMouseEvent", type=t, x=fx + cx, y=fy + cy, button="left", clickCount=1)
                js(f"__satPuppet.ripple({cx}, {cy})")
                time.sleep(0.5)
            if step.get("type") is not None:
                text = str(step["type"])
                for i, ch in enumerate(text):
                    s.call("Input.insertText", text=ch)
                    if i % 3 == 2 or i == len(text) - 1:  # keep the typing in focus
                        pt = js(f"__satPuppet.caret({json.dumps(step.get('into'))})")
                        if pt:
                            js(f"__satPuppet.move({pt[0] + 4}, {pt[1] + 6})")
                    time.sleep(0.05)
                time.sleep(0.5)
            if step.get("key"):
                k = step["key"]
                glyph = {"Enter": "⏎", "Escape": "esc", "Tab": "⇥", "Backspace": "⌫"}.get(k, k)
                js(f"__satPuppet.key({json.dumps(k)}, {json.dumps(glyph)})")
                time.sleep(0.25)
                code = {"Enter": 13, "Escape": 27, "Tab": 9, "Backspace": 8}.get(k, 0)
                text = {"Enter": "\r", "Tab": "\t"}.get(k)
                down = dict(type="keyDown", key=k, code=k, windowsVirtualKeyCode=code)
                if text:  # a real keypress (Enter submits forms only with its text)
                    down.update(text=text, unmodifiedText=text)
                s.call("Input.dispatchKeyEvent", **down)
                s.call("Input.dispatchKeyEvent", type="keyUp", key=k, code=k, windowsVirtualKeyCode=code)
                time.sleep(0.5)
            if zoomed:
                time.sleep(0.5)
                zoom(False, cx, cy)
                time.sleep(0.6)
            time.sleep(step.get("wait", 0) / 1000 + (1.4 if step.get("say") and not target else 0.6))
            v.wait()
        if outro:
            v.say(outro)
            v.wait()
        why = interrupted()
        if why:
            raise RuntimeError(f"stopped, {why}. Nothing was posted; run it again with the window in front")
        js("__satPuppet.say('')")
        time.sleep(0.8)
        js("__satPuppet.done()")
        time.sleep(0.4)
        s.call("Page.stopScreencast")
        stop.set()
        collector.join(timeout=3)
    except (OSError, ConnectionError, RuntimeError, TimeoutError, KeyError, ValueError, TypeError) as e:
        stop.set()
        return False, f"The demo stopped: {e}"
    finally:
        s.close()
        if fs is not None and fs is not s:
            fs.close()

    if len(frames) < 2:
        return False, "Nothing was recorded."
    # Chrome's capture clock and ours differ by a fixed offset; the frame that reached us fastest shows it
    # (the others waited in line while earlier frames were saved). Capture times on our clock keep the
    # picture's own pace and line it up with the voice.
    offset = min(got - shot for shot, _, got in frames)
    frames = [(shot + offset, path) for shot, path, _ in frames]
    # Each frame lasts until the next one; crop the frames to the Canvas.
    listing = os.path.join(frames_dir, "frames.txt")
    with open(listing, "w") as f:
        for (t, path), (t2, _) in zip(frames, frames[1:] + [(frames[-1][0] + 0.5, None)]):
            # each frame lasts exactly until the next (no minimum: at 60 fps a floor would stretch the clip)
            f.write(f"file '{path}'\nduration {max(0.0005, t2 - t):.4f}\n")
        f.write(f"file '{frames[-1][1]}'\n")
    # Frames come at whatever scale Chrome sends; crop by proportion of the viewport.
    crop = f"crop=iw*{fw / vw:.5f}:ih*{fh / vh:.5f}:iw*{fx / vw:.5f}:ih*{fy / vh:.5f}"
    # The narration: each line delayed to when its caption appeared, mixed into one track.
    t0 = frames[0][0]
    voice_in, voice_mix = [], []
    for i, (t, path) in enumerate(v.said):
        voice_in += ["-i", path]
        ms = max(0, int((t - t0) * 1000))
        voice_mix.append(f"[{i + 1}:a]adelay={ms}|{ms}[a{i}]")
    audio = []
    if v.said:
        mix = ";".join(voice_mix) + ";" + "".join(f"[a{i}]" for i in range(len(v.said))) + \
            f"amix=inputs={len(v.said)}:normalize=0:dropout_transition=0,apad[aout]"
        # padded with silence and cut with the video, so the sound lasts exactly as long as the picture
        audio = ["-filter_complex", mix, "-map", "0:v", "-map", "[aout]", "-c:a", "aac", "-b:a", "128k", "-shortest"]
    planned = frames[-1][0] + 0.5 - t0  # the take, start to end, plus the last frame's half second
    r = subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", listing, *voice_in,
                        "-vf", f"{crop},scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=30", *audio, "-t", f"{planned:.3f}", "-pix_fmt", "yuv420p",
                        "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-movflags", "+faststart", out_mp4],
                       capture_output=True, text=True)
    shutil.rmtree(frames_dir, ignore_errors=True)
    if r.returncode != 0:
        return False, "ffmpeg couldn't make the clip: " + r.stderr.strip()[:200]
    first = (v.said[0][0] - t0) if v.said else None
    problem = check_clip(out_mp4, planned, first)
    if problem:
        return False, f"The clip came out wrong, so it wasn't posted: {problem}"
    return True, f"{len(frames)} frames, picture and voice checked"


def check_clip(path, planned, first_line=None):
    """Measure the finished clip before anyone sees it: the picture runs as long as the take did, the voice
    as long as the picture, and the first line starts when it was said. Returns what's wrong, or ''."""
    def probe(*a):
        return subprocess.run(["ffprobe", "-v", "error", *a, "-of", "csv=p=0", path], capture_output=True, text=True).stdout.strip()
    try:
        video = float(probe("-select_streams", "v", "-show_entries", "stream=duration"))
    except ValueError:
        return "it has no picture"
    if abs(video - planned) > max(0.3, planned * 0.02):
        return f"the picture lasts {video:.1f} s but the take lasted {planned:.1f} s"
    if first_line is None:
        return ""
    try:
        audio = float(probe("-select_streams", "a", "-show_entries", "stream=duration"))
    except ValueError:
        return "the narration is missing"
    if abs(audio - video) > 0.3:
        return f"the voice lasts {audio:.1f} s but the picture {video:.1f} s"
    out = subprocess.run(["ffmpeg", "-i", path, "-af", "silencedetect=n=-40dB:d=0.25", "-f", "null", "-"],
                         capture_output=True, text=True).stderr
    m = re.search(r"silence_start: 0\b.*?silence_end: ([\d.]+)", out, re.S)
    onset = float(m.group(1)) if m else 0.0  # no leading silence: the voice starts right away
    if abs(onset - first_line) > 0.35:
        return f"the first line starts at {onset:.2f} s but was said at {first_line:.2f} s"
    return ""
