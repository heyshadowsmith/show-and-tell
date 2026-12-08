#!/usr/bin/env python3
"""Render a plan (a Markdown checklist) as numbered cards for the show-and-tell Canvas tab.

  canvas_plan.py PLAN.md [--out FILE]

PLAN.md format:

  # Title
  Optional intro paragraph.
  - [x] Done step: optional detail after a colon
  - [~] Step in progress
  - [ ] Step not started
  - [-] Dropped step

Writes the page next to PLAN.md (plan.html) unless --out is given, and prints its
path, ready for `record.py --canvas PATH`. Re-render and show it again as steps
change, so the user watches progress live.
"""
import argparse
import html
import os
import re
import sys

ITEM = re.compile(r"^\s*[-*]\s*\[( |x|X|~|-)\]\s*(.+)$")
STATUS = {" ": ("todo", "To do"), "x": ("done", "Done"), "X": ("done", "Done"),
          "~": ("doing", "In progress"), "-": ("dropped", "Dropped")}

CSS = """
:root { --bg:#0b0d12; --card:#11141a; --line:#262a33; --mut:#8b919c; --lime:#c4f141; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: #e6e8ec; font: 15px/1.5 system-ui, sans-serif; padding: 24px 28px 40px; }
h1 { font-size: 22px; margin: 0 0 6px; }
.intro { color: var(--mut); margin: 0 0 14px; max-width: 75ch; }
.bar { height: 6px; border-radius: 999px; background: #1c2029; margin: 0 0 6px; overflow: hidden; }
.bar i { display: block; height: 100%; background: var(--lime); border-radius: 999px; }
.prog { color: var(--mut); font-size: 13px; margin: 0 0 18px; }
ol { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 12px; }
li { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; display: grid; gap: 6px; align-content: start; }
.top { display: flex; align-items: center; gap: 10px; }
.n { width: 28px; height: 28px; border-radius: 50%; display: grid; place-items: center; font-weight: 700; font-size: 14px;
     border: 1.5px solid #3a3f4a; color: var(--mut); flex: none; }
.st { margin-left: auto; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; color: var(--mut); }
.t { font-weight: 600; font-size: 15.5px; }
.d { color: var(--mut); font-size: 13.5px; }
li.done .n { background: var(--lime); border-color: var(--lime); color: var(--bg); }
li.done .t { color: #b9bec7; }
li.doing { border-color: var(--lime); box-shadow: 0 0 0 1px var(--lime); }
li.doing .n { border-color: var(--lime); color: var(--lime); }
li.doing .st { color: var(--lime); }
li.dropped { opacity: .5; } li.dropped .t { text-decoration: line-through; }
.acts { display: flex; gap: 6px; margin-top: 4px; }
.acts button { flex: 1; padding: 5px 0; border-radius: 8px; border: 1px solid var(--line); background: #181c24; color: #c8ccd3; font: 600 12.5px system-ui; cursor: pointer; }
.acts button:hover { border-color: var(--lime); color: var(--lime); }
form { margin-top: 16px; display: flex; gap: 8px; }
textarea { flex: 1; min-height: 44px; padding: 10px 12px; border-radius: 10px; border: 1px solid var(--line); background: var(--card); color: #e6e8ec; font: inherit; resize: vertical; }
form button { padding: 0 18px; border: 0; border-radius: 10px; background: var(--lime); color: var(--bg); font: 600 14px system-ui; cursor: pointer; }
"""


def parse(text):
    title, intro, steps = "Plan", [], []
    for line in text.splitlines():
        if line.startswith("# "):
            title = line[2:].strip()
        elif m := ITEM.match(line):
            body = m.group(2).strip()
            head, _, detail = body.partition(": ")
            steps.append((STATUS[m.group(1)], head, detail))
        elif line.strip() and not steps:
            intro.append(line.strip())
    return title, " ".join(intro), steps


def render(title, intro, steps):
    done = sum(1 for (k, _), *_ in steps if k == "done")
    live = sum(1 for (k, _), *_ in steps if k != "dropped")
    pct = round(100 * done / live) if live else 0
    out = [f"<!doctype html><meta charset='utf-8'><title>{html.escape(title)}</title><style>{CSS}</style>"
           "<script src='/kit.js'></script>",
           f"<h1>{html.escape(title)}</h1>"]
    if intro:
        out.append(f"<p class='intro'>{html.escape(intro)}</p>")
    out.append(f"<div class='bar'><i style='width:{pct}%'></i></div><p class='prog'>{done} of {live} steps done</p><ol>")
    for i, ((kind, label), head, detail) in enumerate(steps, 1):
        d = f"<div class='d'>{html.escape(detail)}</div>" if detail else ""
        step = html.escape(f"step {i} ({head})", quote=True)
        acts = "" if kind in ("done", "dropped") else (
            f"<div class='acts'><button data-pick='Start {step}'>Start</button>"
            f"<button data-pick='Skip {step}'>Skip</button></div>")
        out.append(f"<li class='{kind}'><div class='top'><span class='n'>{i}</span><span class='st'>{label}</span></div>"
                   f"<div class='t'>{html.escape(head)}</div>{d}{acts}</li>")
    out.append("</ol><form data-send='Plan feedback'><textarea placeholder='Change the plan: reorder, add a step, cut one…  (⌘↵ to send)'></textarea>"
               "<button>Send</button></form>")
    return "\n".join(out)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("plan", help="the plan as a Markdown checklist")
    ap.add_argument("--out", help="where to write the page (default: plan.html next to the plan)")
    args = ap.parse_args()
    try:
        with open(args.plan) as f:
            text = f.read()
    except OSError as e:
        sys.exit(str(e))
    out = args.out or os.path.join(os.path.dirname(os.path.abspath(args.plan)), "plan.html")
    with open(out, "w") as f:
        f.write(render(*parse(text)))
    print(out)


if __name__ == "__main__":
    main()
