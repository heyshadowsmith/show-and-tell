#!/usr/bin/env python3
"""Render a git diff as a readable HTML page for the show-and-tell Canvas tab.

  canvas_diff.py [--repo DIR] [--out FILE] [--title TEXT] [-- git diff args...]
  git diff ... | canvas_diff.py --stdin [--out FILE]

Writes the page (default: a temp file) and prints its path, ready for
`record.py --canvas PATH`. Each file gets a card with its own line numbers,
so the user can point at a line and say "this one".
"""
import argparse
import html
import os
import re
import subprocess
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from highlight import THEME_CSS, highlight_line_guess  # noqa: E402

HUNK = re.compile(r"^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)")

CSS = """
:root { --bg:#0b0d12; --card:#11141a; --line:#262a33; --mut:#8b919c; --lime:#c4f141;
        --add:#12261a; --add-n:#1a3a24; --add-t:#9fe3b0; --del:#2a1416; --del-n:#3d1c20; --del-t:#f2a7ad; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: #e6e8ec; font: 14px/1.5 system-ui, sans-serif; padding: 22px 26px 40px; }
h1 { font-size: 20px; margin: 0 0 4px; }
.sum { color: var(--mut); margin: 0 0 18px; }
.sum b.a { color: var(--add-t); } .sum b.d { color: var(--del-t); }
.file { background: var(--card); border: 1px solid var(--line); border-radius: 12px; margin: 0 0 18px; overflow: hidden; }
.fh { display: flex; align-items: center; gap: 12px; padding: 10px 14px; border-bottom: 1px solid var(--line); position: sticky; top: 0; background: var(--card); z-index: 1; }
.fh .n { font-weight: 700; color: var(--bg); background: var(--lime); border-radius: 6px; padding: 1px 8px; font-size: 13px; }
.fh .p { font: 600 14px ui-monospace, SFMono-Regular, Menlo, monospace; }
.fh .st { margin-left: auto; font: 600 13px ui-monospace, Menlo, monospace; }
.fh .st .a { color: var(--add-t); } .fh .st .d { color: var(--del-t); }
.fh .tag { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; color: var(--mut); border: 1px solid var(--line); border-radius: 999px; padding: 1px 8px; }
table { width: 100%; border-collapse: collapse; font: 13.5px/1.6 ui-monospace, SFMono-Regular, Menlo, monospace; table-layout: fixed; }
td { padding: 0 10px; vertical-align: top; }
td.ln { text-align: right; color: #5c626d; user-select: none; padding-right: 8px; }
td.sg { padding: 0; text-align: center; user-select: none; color: var(--mut); }
td.c { white-space: pre-wrap; overflow-wrap: anywhere; }
tr.add td { background: var(--add); } tr.add td.ln { background: var(--add-n); color: var(--add-t); } tr.add td.sg { color: var(--add-t); }
tr.del td { background: var(--del); } tr.del td.ln { background: var(--del-n); color: var(--del-t); } tr.del td.sg { color: var(--del-t); }
tr.hunk td { background: #151a24; color: #7fa7d9; padding: 4px 10px; font-size: 12.5px; }
.empty { color: var(--mut); padding: 40px; text-align: center; }
"""


def parse(diff):
    files, cur, old, new = [], None, 0, 0
    for line in diff.splitlines():
        if line.startswith("diff --git "):
            m = re.match(r"diff --git a/(.*) b/(.*)", line)
            cur = {"path": m.group(2) if m else line[11:], "rows": [], "add": 0, "del": 0, "tag": ""}
            files.append(cur)
        elif cur is None:
            continue
        elif line.startswith("new file"):
            cur["tag"] = "new"
        elif line.startswith("deleted file"):
            cur["tag"] = "deleted"
        elif line.startswith("rename to "):
            cur["tag"] = "renamed"
            cur["path"] = line[len("rename to "):]
        elif line.startswith("Binary files"):
            cur["tag"] = "binary"
        elif line.startswith(("--- ", "+++ ", "index ", "old mode", "new mode", "similarity", "rename from")):
            continue
        elif line.startswith("@@"):
            m = HUNK.match(line)
            if m:
                old, new = int(m.group(1)), int(m.group(2))
                cur["rows"].append(("hunk", "", "", m.group(3).strip()))
        elif line.startswith("+"):
            cur["rows"].append(("add", "", new, line[1:])); new += 1; cur["add"] += 1
        elif line.startswith("-"):
            cur["rows"].append(("del", old, "", line[1:])); old += 1; cur["del"] += 1
        elif line.startswith("\\"):
            continue
        else:
            cur["rows"].append(("ctx", old, new, line[1:] if line.startswith(" ") else line)); old += 1; new += 1
    return files


def render(files, title):
    adds = sum(f["add"] for f in files)
    dels = sum(f["del"] for f in files)
    out = [f"<!doctype html><meta charset='utf-8'><title>{html.escape(title)}</title><style>{CSS}{THEME_CSS}</style>",
           f"<h1>{html.escape(title)}</h1>",
           f"<p class='sum'>{len(files)} file{'s' if len(files) != 1 else ''} · "
           f"<b class='a'>+{adds}</b> <b class='d'>−{dels}</b></p>"]
    if not files:
        out.append("<div class='empty'>No changes.</div>")
    for i, f in enumerate(files, 1):
        tag = f"<span class='tag'>{f['tag']}</span>" if f["tag"] else ""
        out.append(f"<section class='file'><div class='fh'><span class='n'>{i}</span>"
                   f"<span class='p'>{html.escape(f['path'])}</span>{tag}"
                   f"<span class='st'><span class='a'>+{f['add']}</span> <span class='d'>−{f['del']}</span></span></div>"
                   "<table><colgroup><col style='width:56px'><col style='width:56px'><col style='width:22px'><col></colgroup>")
        for kind, o, n, text in f["rows"]:
            t = (html.escape(text) if kind == "hunk" else highlight_line_guess(text, f["path"])) or " "
            if kind == "hunk":
                out.append(f"<tr class='hunk'><td colspan='4'>{t}</td></tr>")
            else:
                sign = {"add": "+", "del": "−"}.get(kind, "")
                out.append(f"<tr class='{kind}'><td class='ln'>{o}</td><td class='ln'>{n}</td>"
                           f"<td class='sg'>{sign}</td><td class='c'>{t}</td></tr>")
        out.append("</table></section>")
    return "\n".join(out)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--repo", default=".", help="repository to diff (default: current folder)")
    ap.add_argument("--stdin", action="store_true", help="read the diff from stdin")
    ap.add_argument("--out", help="where to write the page (default: a temp file)")
    ap.add_argument("--title", default="Changes")
    ap.add_argument("git_args", nargs=argparse.REMAINDER, help="args after -- go to git diff")
    args = ap.parse_args()
    if args.stdin:
        diff = sys.stdin.read()
    else:
        git_args = [a for a in args.git_args if a != "--"]
        r = subprocess.run(["git", "-C", args.repo, "diff", "--no-color", "--no-ext-diff", *git_args],
                           capture_output=True, text=True)
        if r.returncode != 0:
            sys.exit(r.stderr.strip())
        diff = r.stdout
    out = args.out or os.path.join(tempfile.mkdtemp(prefix="show-and-tell-diff-"), "index.html")
    with open(out, "w") as f:
        f.write(render(parse(diff), args.title))
    print(out)


if __name__ == "__main__":
    main()
