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
import socket
import struct
import urllib.request
from urllib.parse import urlparse

PORT = 9223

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
  const cs = getComputedStyle(el), r = el.getBoundingClientRect();
  const text = (el.innerText || el.value || el.getAttribute('aria-label') || el.alt || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  return {
    selector: sel(el), tag: el.localName, text, source,
    size: Math.round(r.width) + 'x' + Math.round(r.height),
    styles: { font: cs.fontSize + ' ' + cs.fontWeight, color: cs.color, background: cs.backgroundColor,
              padding: cs.padding, margin: cs.margin, radius: cs.borderRadius },
    page: location.href, inCanvas: window.top !== window,
  };
}"""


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
    for t in targets:
        if t.get("type") == "page" and t.get("url", "").startswith(origin):
            return t.get("webSocketDebuggerUrl")
    return None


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
        return info if info and info.get("inCanvas") else None  # only what's in the Canvas, not the recorder itself
    except (OSError, ConnectionError, RuntimeError, KeyError, ValueError, TypeError):
        return None
    finally:
        if ws:
            ws.close()
