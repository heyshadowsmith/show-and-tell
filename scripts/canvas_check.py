#!/usr/bin/env python3
"""Screenshot what's on the Canvas now, for a check *after* showing it (run it in the background).

    python3 canvas_check.py [--width 1400] [--height 2400] [--out FILE]

Loads the current Canvas page from the recorder in headless Chrome (so /vendor/board/board.js,
Tailwind and /kit.js all work, unlike file://), waits for scripts, and prints the PNG's path.
Read the PNG; if something's off, fix the file and show it again.
"""
import argparse, json, os, subprocess, sys, tempfile, time, urllib.request

PORT = int(os.environ.get("SHOW_AND_TELL_PORT", "47615"))
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--width", type=int, default=1400)
    ap.add_argument("--height", type=int, default=2400)
    ap.add_argument("--out")
    a = ap.parse_args()
    try:
        state = json.load(urllib.request.urlopen(f"http://localhost:{PORT}/api/state", timeout=5))
    except Exception as e:
        sys.exit(f"recorder not reachable on :{PORT} ({e})")
    c = state.get("canvas")
    if not c:
        sys.exit("nothing on the Canvas")
    url = c.get("url") or f"http://localhost:{PORT}/canvas/?v={c['version']}"
    out = a.out or os.path.join(tempfile.gettempdir(), f"canvas-check-{int(time.time())}.png")
    subprocess.run([CHROME, "--headless=new", "--hide-scrollbars", f"--window-size={a.width},{a.height}",
                    "--virtual-time-budget=4000", f"--screenshot={out}", url],
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=60)
    if not os.path.exists(out):
        sys.exit("screenshot failed")
    print(out)


if __name__ == "__main__":
    main()
