#!/usr/bin/env python3
"""Download the models Show & Tell uses into ~/.show-and-tell/models, if they aren't there yet.

    python3 fetch_models.py [--check] [--json]

  ggml-base.bin            Whisper for whisper-server: transcribes while you talk (~148 MB)
  kokoro/…                 Claude's voice, read-aloud replies (~125 MB)

The Mac app runs this on first launch and shows its progress (--json prints one JSON object per line:
{"file", "done", "total"}, then {"ok": true}). --check only says whether anything is missing (exit 1 if so).
A model that fails to download is skipped: Show & Tell works without both (faster-whisper and the Mac's voices).
Standard library only, so it runs on any Python 3.
"""
import argparse, json, os, sys, urllib.request

MODELS = os.path.join(os.environ.get("SHOW_AND_TELL_MODELS") or os.path.expanduser("~/.show-and-tell/models"))
FILES = [
    ("ggml-base.bin", "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin", "Speech to text"),
    ("kokoro/kokoro-v1.0.int8.onnx",
     "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.int8.onnx", "Claude's voice"),
    ("kokoro/voices-v1.0.bin",
     "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin", "Claude's voice"),
]


def missing():
    def have(name):
        p = os.path.join(MODELS, name)
        return os.path.isfile(p) and os.path.getsize(p) > 0
    return [f for f in FILES if not have(f[0])]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args()
    todo = missing()
    if a.check:
        for name, _, label in todo:
            print(f"missing: {name} ({label})")
        sys.exit(1 if todo else 0)

    def say(**kw):
        if a.json:
            print(json.dumps(kw), flush=True)
        elif "error" in kw:
            print(f"{kw['file']}: {kw['error']}", file=sys.stderr)
        elif kw.get("done") == kw.get("total"):
            print(f"{kw['file']}: done", flush=True)

    failed = []
    for name, url, label in todo:
        dest = os.path.join(MODELS, name)
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        part = dest + ".part"
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "show-and-tell"})
            with urllib.request.urlopen(req, timeout=30) as r, open(part, "wb") as out:
                total, done, last = int(r.headers.get("Content-Length") or 0), 0, -1
                while True:
                    chunk = r.read(1 << 20)
                    if not chunk:
                        break
                    out.write(chunk)
                    done += len(chunk)
                    pct = done * 100 // total if total else 0
                    if pct != last:
                        last = pct
                        say(file=name, label=label, done=done, total=total)
            os.replace(part, dest)
            say(file=name, label=label, done=done, total=done)
        except Exception as e:  # noqa: BLE001 (any failure: skip this model, keep going)
            failed.append(name)
            try:
                os.remove(part)
            except OSError:
                pass
            say(file=name, label=label, error=str(e))
    say(ok=not failed, failed=failed)
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
