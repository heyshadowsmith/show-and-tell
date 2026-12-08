#!/usr/bin/env python3
"""Render source code with highlighted, labelled lines for the show-and-tell Canvas.

  canvas_code.py FILE --mark 67-68:"The filter buttons you clicked" --mark 178-181:"What a click does"
                 [--context 3] [--title TEXT] [--out FILE]

Shows only the marked ranges (plus a few lines of context each), with real line
numbers, so "this is the code behind what you pointed at" is one glance. Prints
the page's path, ready for `record.py --canvas PATH`.
"""
import argparse
import html
import os
import re
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from highlight import THEME_CSS, highlight_lines  # noqa: E402

CSS = """
:root { --bg:#0b0d12; --card:#11141a; --line:#262a33; --mut:#8b919c; --lime:#c4f141; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: #e6e8ec; font: 14px/1.5 system-ui, sans-serif; padding: 22px 26px 40px; }
h1 { font-size: 20px; margin: 0 0 4px; }
.sub { color: var(--mut); margin: 0 0 18px; font: 13px ui-monospace, Menlo, monospace; }
.chunk { background: var(--card); border: 1px solid var(--line); border-radius: 12px; margin: 0 0 16px; overflow: hidden; }
.ch { display: flex; align-items: center; gap: 10px; padding: 9px 14px; border-bottom: 1px solid var(--line); }
.ch .n { font-weight: 700; color: var(--bg); background: var(--lime); border-radius: 6px; padding: 1px 8px; font-size: 13px; }
.ch b { font-size: 14.5px; }
.ch .at { margin-left: auto; color: var(--mut); font: 12.5px ui-monospace, Menlo, monospace; }
table { width: 100%; border-collapse: collapse; font: 13.5px/1.65 ui-monospace, SFMono-Regular, Menlo, monospace; table-layout: fixed; }
col.ln { width: 58px; }
td { padding: 0 12px; vertical-align: top; }
td.ln { text-align: right; color: #5c626d; user-select: none; }
td.c { white-space: pre-wrap; overflow-wrap: anywhere; }
tr.hl td { background: rgba(196, 241, 65, .09); }
tr.hl td.ln { color: var(--lime); box-shadow: inset 3px 0 0 var(--lime); }
.gap td { color: #4a505b; text-align: center; padding: 2px; font-size: 12px; }
"""


def parse_mark(text):
    m = re.match(r"^(\d+)(?:-(\d+))?(?::(.*))?$", text.strip())
    if not m:
        raise argparse.ArgumentTypeError(f"bad --mark {text!r}: use START[-END][:label]")
    a = int(m.group(1))
    return a, int(m.group(2) or a), (m.group(3) or "").strip()


def render(path, lines, marks, context, title):
    hl = highlight_lines(lines, path)
    out = [f"<!doctype html><meta charset='utf-8'><title>{html.escape(title)}</title><style>{CSS}{THEME_CSS}</style>",
           "<script src='/kit.js'></script>",
           f"<h1>{html.escape(title)}</h1><p class='sub'>{html.escape(path)}</p>"]
    for i, (a, b, label) in enumerate(marks, 1):
        lo, hi = max(1, a - context), min(len(lines), b + context)
        out.append(f"<section class='chunk' id='m{i}'><div class='ch'><span class='n'>{i}</span>"
                   f"<b>{html.escape(label or f'Lines {a}–{b}')}</b><span class='at'>{a}{'–' + str(b) if b != a else ''}</span></div>"
                   "<table><colgroup><col class='ln'><col></colgroup>")
        if lo > 1:
            out.append("<tr class='gap'><td colspan='2'>⋯</td></tr>")
        for n in range(lo, hi + 1):
            cls = " class='hl'" if a <= n <= b else ""
            out.append(f"<tr{cls} id='L{n}'><td class='ln'>{n}</td><td class='c'>{hl[n - 1] or ' '}</td></tr>")
        if hi < len(lines):
            out.append("<tr class='gap'><td colspan='2'>⋯</td></tr>")
        out.append("</table></section>")
    return "\n".join(out)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file")
    ap.add_argument("--mark", action="append", type=parse_mark, required=True, help='START[-END][:label], repeatable')
    ap.add_argument("--context", type=int, default=3)
    ap.add_argument("--title", default="The code behind it")
    ap.add_argument("--out")
    args = ap.parse_args()
    try:
        with open(args.file, errors="replace") as f:
            lines = f.read().splitlines()
    except OSError as e:
        sys.exit(str(e))
    out = args.out or os.path.join(tempfile.mkdtemp(prefix="show-and-tell-code-"), "index.html")
    with open(out, "w") as f:
        f.write(render(args.file, lines, args.mark, args.context, args.title))
    print(out)


if __name__ == "__main__":
    main()
