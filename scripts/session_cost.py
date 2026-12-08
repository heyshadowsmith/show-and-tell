"""What this Claude Code session has cost so far, at API prices (the /cost play button).

Reads the session's transcript (~/.claude/projects/*/<session id>.jsonl, the id from
--session or CLAUDE_CODE_SESSION_ID), adds up the usage of each model call once, and
prices it per model. Without an id it finds, it says so rather than guess another session.

  session_cost.py [--session ID]
"""
import argparse
import glob
import json
import os
import sys

# $ per million tokens: input, output, cache read. Cache writes are priced from input:
# 1.25x for the 5-minute cache, 2x for the 1-hour cache.
PRICES = {
    "claude-fable-5-2": (8, 40, 0.20), "claude-mythos-5-2": (8, 40, 0.20),
    "claude-fable-5-1": (10, 50, 1.00), "claude-fable-5": (10, 50, 1.00),
    "claude-opus-5-5": (4, 20, 0.20), "claude-opus-5": (5, 25, 0.50),
    "claude-opus-4-8": (5, 25, 0.50), "claude-opus-4-7": (5, 25, 0.50), "claude-opus-4-6": (5, 25, 0.50),
    "claude-sonnet-5-5": (2, 10, 0.10), "claude-sonnet-5": (2, 10, 0.20), "claude-sonnet-4-6": (3, 15, 0.30),
    "claude-haiku-5-5": (0.10, 0.50, 0.01), "claude-haiku-4-5": (1, 5, 0.10),
}


def find_transcript(sid):
    if not sid:
        return None
    hits = glob.glob(os.path.join(os.path.expanduser("~/.claude/projects"), "*", sid + ".jsonl"))
    return hits[0] if hits else None


def price_for(model):
    model = (model or "").split("[")[0]
    for k in sorted(PRICES, key=len, reverse=True):
        if model.startswith(k):
            return k, PRICES[k]
    return None, None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--session", default=os.environ.get("CLAUDE_CODE_SESSION_ID"))
    a = ap.parse_args()
    path = find_transcript(a.session)
    if not path:
        sys.exit("Can't tell which Claude Code session this is: " + (f"no transcript for session {a.session}." if a.session
                 else "CLAUDE_CODE_SESSION_ID isn't set.") + " Type /cost in the Claude Code terminal instead.")
    seen, first, last = set(), None, None
    per = {}  # model -> token totals
    for line in open(path, encoding="utf-8", errors="replace"):
        try:
            d = json.loads(line)
        except ValueError:
            continue
        m = d.get("message")
        if not isinstance(m, dict) or not m.get("usage") or m.get("id") in seen:
            continue
        seen.add(m.get("id"))
        ts = d.get("timestamp")
        first, last = first or ts, ts or last
        u, t = m["usage"], per.setdefault(m.get("model") or "?", dict(calls=0, inp=0, out=0, cr=0, cw5=0, cw60=0))
        t["calls"] += 1
        t["inp"] += u.get("input_tokens") or 0
        t["out"] += u.get("output_tokens") or 0
        t["cr"] += u.get("cache_read_input_tokens") or 0
        cc = u.get("cache_creation") or {}
        w60 = cc.get("ephemeral_1h_input_tokens")
        if w60 is None:  # no split given: Claude Code uses the 1-hour cache
            w60, w5 = u.get("cache_creation_input_tokens") or 0, 0
        else:
            w5 = cc.get("ephemeral_5m_input_tokens") or 0
        t["cw60"] += w60
        t["cw5"] += w5

    def tok(n):
        return f"{n / 1e6:.1f}M" if n >= 1e6 else f"{n / 1e3:.0f}K" if n >= 1e3 else str(n)

    total, rows, unpriced = 0.0, [], []
    for model, t in per.items():
        key, p = price_for(model)
        if not p:
            unpriced.append(model)
            continue
        i, o, r = p
        parts = [("Output", t["out"], t["out"] * o), ("Cache reads", t["cr"], t["cr"] * r),
                 ("Cache writes", t["cw5"] + t["cw60"], t["cw5"] * i * 1.25 + t["cw60"] * i * 2),
                 ("Uncached input", t["inp"], t["inp"] * i)]
        rows.append((key, t["calls"], [(n, k, c / 1e6) for n, k, c in parts]))
        total += sum(c for _, _, c in parts) / 1e6

    mins = ""
    try:
        from datetime import datetime
        f = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00"))
        mins = f" over {round((f(last) - f(first)).total_seconds() / 60)} min"
    except Exception:
        pass
    print(f"Session cost at API prices: ${total:,.2f}  ({len(seen)} model calls{mins})\n")
    for key, calls, parts in rows:
        print(f"{key} · {calls} calls")
        for n, k, c in parts:
            print(f"  {n:<15} {tok(k):>7}   ${c:,.2f}")
    if unpriced:
        print("\nNo price known for: " + ", ".join(unpriced))
    print("\nA subscription plan (Pro, Max, Ultra) covers this usage: it is not billed per token.")


if __name__ == "__main__":
    main()
