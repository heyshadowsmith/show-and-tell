"""Ask the recorder's Chrome what's under a point on screen: "point at code, not pixels".

The recorder's own Chrome window is started with --remote-debugging-port (on
127.0.0.1, in its own profile). When the user clicks or holds the pointer still on
something in the Canvas, element_at() asks Chrome, over the DevTools protocol,
for the element at that spot: tag, selector, text, a few styles and, for React,
Vue and Svelte dev builds, the source file and line.

Standard library only, so it carries a tiny WebSocket client.
"""
import base64
import json
import os
import re
import socket
import struct
import urllib.request
from urllib.parse import urlparse

PORT = int(os.environ.get("SHOW_AND_TELL_CDP_PORT") or 9223)  # the recorder Chrome's debugging port

# Runs inside the page, on the element that was pointed at.
INFO_FN = r"""function () {
  const el = this.nodeType === 1 ? this : this.parentElement;
  if (!el) return null;
  const sel = (n) => {
    const parts = [];
    for (let e = n; e && e.nodeType === 1 && parts.length < 4; e = e.parentElement) {
      let p = e.localName;
      if (e.id) { parts.unshift(p + '#' + e.id); break; }
      const cls = [...e.classList].filter((c) => !/^(css|sc|jsx|svelte)-/.test(c)).slice(0, 2);
      if (cls.length) p += '.' + cls.join('.');
      parts.unshift(p);
    }
    return parts.join(' > ');
  };
  // Where it comes from in the source, when a dev build says so.
  let source = null;
  for (let e = el; e && !source; e = e.parentElement) {
    const d = e.dataset || {};
    if (d.astroSourceFile) { source = d.astroSourceFile + (d.astroSourceLoc ? ':' + d.astroSourceLoc : ''); break; }  // Astro dev
    const attr = d.source || d.loc || d.inspectorRelativePath || d.inspPath;
    if (attr) { source = attr + (d.inspectorLine ? ':' + d.inspectorLine : ''); break; }
    const fk = Object.keys(e).find((k) => k.startsWith('__reactFiber$'));
    for (let f = fk && e[fk]; f && !source; f = f.return) {
      if (f._debugSource) source = f._debugSource.fileName + ':' + f._debugSource.lineNumber;
    }
    if (e.__svelte_meta && e.__svelte_meta.loc) source = e.__svelte_meta.loc.file + ':' + e.__svelte_meta.loc.line;
    const vue = e.__vueParentComponent;
    if (!source && vue && vue.type && vue.type.__file) source = vue.type.__file;
  }
  // An exact path (with :nth-child), so Claude can ring this very element again later.
  const path = [];
  for (let e = el; e && e.nodeType === 1 && e !== document.documentElement; e = e.parentElement) {
    if (e.id) { path.unshift('#' + CSS.escape(e.id)); break; }
    path.unshift(e.localName + ':nth-child(' + ([...e.parentElement.children].indexOf(e) + 1) + ')');
  }
  const cs = getComputedStyle(el), r = el.getBoundingClientRect();
  const text = (el.innerText || el.value || el.getAttribute('aria-label') || el.alt || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  return {
    selector: sel(el), path: path.join(' > '), tag: el.localName, text, source,
    size: Math.round(r.width) + 'x' + Math.round(r.height),
    styles: { font: cs.fontSize + ' ' + cs.fontWeight, color: cs.color, background: cs.backgroundColor,
              padding: cs.padding, margin: cs.margin, radius: cs.borderRadius },
    page: location.href, inCanvas: window.top !== window,
  };
}"""


def source_from_html(info):
    """Some dev servers (Astro) put the source file and line in the HTML they serve, then
    strip it from the live page. Find the element's text in that HTML and take the source
    of the closest tag that has one."""
    page, text = info.get("page", ""), (info.get("text") or "").strip()
    if not page.startswith(("http://localhost", "http://127.0.0.1")) or not text:
        return None
    try:
        with urllib.request.urlopen(page, timeout=2) as r:
            doc = r.read(2_000_000).decode("utf-8", "replace")
    except (OSError, ValueError):
        return None
    words = text.split()
    for probe in (text, " ".join(words[:4]), words[0] if words else ""):
        i = doc.find(probe) if probe else -1
        if i < 0:
            i = doc.lower().find(probe.lower()) if probe else -1
        if i >= 0:
            found = list(re.finditer(r'data-astro-source-file="([^"]+)"\s+data-astro-source-loc="([^"]+)"', doc[:i]))
            if found:
                f, loc = found[-1].groups()
                return f"{f}:{loc}"
    return None


class WS:
    """Just enough WebSocket to talk to Chrome on localhost."""

    def __init__(self, url, timeout=2.0):
        u = urlparse(url)
        self.sock = socket.create_connection((u.hostname, u.port), timeout=timeout)
        key = base64.b64encode(os.urandom(16)).decode()
        self.sock.sendall((f"GET {u.path} HTTP/1.1\r\nHost: {u.hostname}:{u.port}\r\nUpgrade: websocket\r\n"
                           f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n").encode())
        head = b""
        while b"\r\n\r\n" not in head:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise ConnectionError("no handshake")
            head += chunk
        if b" 101 " not in head.split(b"\r\n", 1)[0]:
            raise ConnectionError("handshake refused")
        self.buf = head.split(b"\r\n\r\n", 1)[1]
        self.next_id = 0

    def _read(self, n):
        while len(self.buf) < n:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise ConnectionError("closed")
            self.buf += chunk
        out, self.buf = self.buf[:n], self.buf[n:]
        return out

    def send(self, text):
        data = text.encode()
        mask = os.urandom(4)
        n = len(data)
        head = bytes([0x81]) + (bytes([0x80 | n]) if n < 126 else
                                bytes([0x80 | 126]) + struct.pack(">H", n) if n < 65536 else
                                bytes([0x80 | 127]) + struct.pack(">Q", n))
        self.sock.sendall(head + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def recv(self):
        parts = []
        while True:
            b1, b2 = self._read(2)
            n = b2 & 0x7F
            if n == 126:
                n = struct.unpack(">H", self._read(2))[0]
            elif n == 127:
                n = struct.unpack(">Q", self._read(8))[0]
            payload = self._read(n)
            if b1 & 0x0F == 8:
                raise ConnectionError("closed")
            parts.append(payload)
            if b1 & 0x80:
                return b"".join(parts).decode("utf-8", "replace")

    def call(self, method, **params):
        self.next_id += 1
        mid = self.next_id
        self.send(json.dumps({"id": mid, "method": method, "params": params}))
        while True:
            msg = json.loads(self.recv())
            if msg.get("id") == mid:
                if "error" in msg:
                    raise RuntimeError(msg["error"].get("message", "error"))
                return msg.get("result", {})

    def close(self):
        try:
            self.sock.close()
        except OSError:
            pass


def recorder_page(origin):
    """The DevTools WebSocket URL of the recorder page, or None."""
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/json", timeout=1) as r:
            targets = json.loads(r.read())
    except (OSError, ValueError):
        return None
    pages = [t for t in targets if t.get("type") == "page" and t.get("url", "").startswith(origin)]
    # With a stale second recorder tab open, prefer the one whose Canvas is showing (an
    # out-of-process Canvas shows up as an "iframe" target whose parent is that page).
    with_canvas = {t.get("parentId") for t in targets if t.get("type") == "iframe" and "/canvas/" in t.get("url", "")}
    pages.sort(key=lambda t: t.get("id") not in with_canvas)
    return pages[0].get("webSocketDebuggerUrl") if pages else None


def element_at(gx, gy, origin):
    """The element under screen point (gx, gy) in the recorder window, if the window is in front.

    gx, gy are screen points with the origin at the top-left of the main display.
    Returns a dict (see INFO_FN) or None.
    """
    url = recorder_page(origin)
    if not url:
        return None
    ws = None
    try:
        ws = WS(url)
        geo = ws.call("Runtime.evaluate", returnByValue=True, expression=
                      "JSON.stringify([screenX, screenY + (outerHeight - innerHeight), document.hasFocus()])")
        sx, sy, focused = json.loads(geo["result"]["value"])
        if not focused:  # another app is in front; the point isn't on this page
            return None
        ws.call("DOM.getDocument", depth=0)
        hit = ws.call("DOM.getNodeForLocation", x=int(gx - sx), y=int(gy - sy), includeUserAgentShadowDOM=False,
                      ignorePointerEventsNone=True)
        obj = ws.call("DOM.resolveNode", backendNodeId=hit["backendNodeId"])["object"]
        res = ws.call("Runtime.callFunctionOn", objectId=obj["objectId"], functionDeclaration=INFO_FN, returnByValue=True)
        info = res.get("result", {}).get("value")
        if info and info.get("inCanvas") and not info.get("source"):
            info["source"] = source_from_html(info)
        return info if info and info.get("inCanvas") else None  # only what's in the Canvas, not the recorder itself
    except (OSError, ConnectionError, RuntimeError, KeyError, ValueError, TypeError):
        return None
    finally:
        if ws:
            ws.close()


# Draws Claude's rings inside the user's own app in the Canvas, where kit.js isn't loaded.
# Marks are {selector, label} or {x, y, label} (points in the app's viewport). They appear
# one after another, numbered, so a replay of "what you did" reads in order.
DRAW_JS = r"""(marks) => {
  document.querySelectorAll('.sat-mark').forEach((el) => el.remove());
  if (!document.getElementById('sat-mark-style')) {
    const st = document.createElement('style');
    st.id = 'sat-mark-style';
    st.textContent = `.sat-mark{position:absolute;pointer-events:none;z-index:2147483647;border:2.5px dashed #c4f141;border-radius:14px;
      background:rgba(196,241,65,.06);animation:sat-in .35s ease-out both,sat-pulse 1.6s ease-in-out .35s infinite}
      .sat-mark b{position:absolute;left:-3px;bottom:calc(100% + 8px);white-space:nowrap;background:#c4f141;color:#0b0d12;
      font:600 13px system-ui,sans-serif;padding:3px 10px;border-radius:999px;box-shadow:0 4px 14px rgba(0,0,0,.4)}
      @keyframes sat-in{from{transform:scale(1.25);opacity:0}}@keyframes sat-pulse{50%{border-color:rgba(196,241,65,.45)}}`;
    document.head.append(st);
  }
  marks.forEach((m, i) => setTimeout(() => {
    let el = null;
    try { el = m.selector ? document.querySelector(m.selector) : document.elementFromPoint(m.x, m.y); } catch (e) {}
    if (!el) return;
    if (i === 0) el.scrollIntoView({ block: 'nearest' });
    const r = el.getBoundingClientRect(), pad = 8, ring = document.createElement('div');
    ring.className = 'sat-mark';
    Object.assign(ring.style, { left: r.left + scrollX - pad + 'px', top: r.top + scrollY - pad + 'px',
                                width: r.width + pad * 2 + 'px', height: r.height + pad * 2 + 'px' });
    if (m.label) { const b = document.createElement('b'); b.textContent = m.label; ring.append(b); }
    document.body.append(ring);
  }, i * 650));
}"""


def draw_in_canvas(origin, marks):
    """Draw rings inside the Canvas iframe (the user's app). Screen marks {gx, gy} are mapped into it."""
    url = recorder_page(origin)
    if not url:
        return False
    ws = None
    try:
        ws = WS(url)
        geo = ws.call("Runtime.evaluate", returnByValue=True, expression=
                      "(() => { const r = document.getElementById('canvas').getBoundingClientRect();"
                      " return JSON.stringify([screenX + r.left, screenY + (outerHeight - innerHeight) + r.top]); })()")
        ox, oy = json.loads(geo["result"]["value"])
        out = []
        for m in marks:
            if "gx" in m:
                out.append({"x": m["gx"] - ox, "y": m["gy"] - oy, "label": m.get("label", "")})
            else:
                out.append(m)
        tree = ws.call("Page.getFrameTree")["frameTree"]
        child = (tree.get("childFrames") or [None])[0]
        if not child:
            return False
        ctx = ws.call("Page.createIsolatedWorld", frameId=child["frame"]["id"], worldName="show-and-tell")["executionContextId"]
        ws.call("Runtime.evaluate", contextId=ctx, expression=f"({DRAW_JS})({json.dumps(out)})")
        return True
    except (OSError, ConnectionError, RuntimeError, KeyError, ValueError, TypeError, IndexError):
        return False
    finally:
        if ws:
            ws.close()
