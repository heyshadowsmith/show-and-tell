#!/usr/bin/env python3
"""Keeps process_video.py loaded for a whole video conversation.

record.py starts this once per session (in the venv) and sends it jobs as JSON lines on stdin,
so the Python start-up, the numpy/faster-whisper imports and the Whisper model load happen once
instead of for every clip. Jobs run concurrently (a clip can start recording while the last one
is still being processed); every answer is one JSON line on stdout carrying the job's id.

  {"id": 7, "args": [...process_video.py command line...]}
      -> {"id": 7, "prompt": "/path/prompt.md"}  or  {"id": 7, "error": "..."}

Live screenshots, while a clip is still recording:

  {"id": "s7", "op": "shots_start", "video": ".../screen.webm", "out": DIR,
   "threshold": 0.02, "mask": null, "max_width": 1600}
      follows the growing recording into one ffmpeg, finding the moments the screen changed
      and keeping a full-size JPEG of every sample in DIR/.samples
  {"id": "s7", "op": "shots_finish"}   (after the last chunk is written)
      -> {"id": "s7", "live_shots": "DIR/live_shots.json", "samples": "DIR/.samples"}
  {"id": "s7", "op": "shots_cancel"}

On start-up it loads the default Whisper model straight away (unless SHOW_AND_TELL_PRELOAD=0,
which record.py sets when whisper.cpp does the transcript), so the first clip doesn't wait.
"""
import json
import os
import subprocess
import sys
import threading
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import process_video as P  # noqa: E402

OUT = threading.Lock()
LIVE = {}


def answer(obj):
    with OUT:
        sys.stdout.write(json.dumps(obj) + "\n")
        sys.stdout.flush()


class LiveShots:
    """Finds screenshot moments in a recording while it is still being written."""

    def __init__(self, video, out, threshold, mask, max_width):
        self.video, self.out = video, out
        self.samples = os.path.join(out, ".samples")
        self.finder = P.ChangeFinder(threshold, P.build_mask(mask))
        self.proc = subprocess.Popen(P.sampler_cmd("pipe:0", self.samples, max_width),
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self.done = threading.Event()   # set when the recording is complete
        self.error = None
        self.feeder = threading.Thread(target=self.feed, daemon=True)
        self.reader = threading.Thread(target=self.read, daemon=True)
        self.feeder.start()
        self.reader.start()

    def feed(self):
        """Tail the growing file into ffmpeg; after `done`, send what's left and close."""
        pos = 0
        try:
            while True:
                finished = self.done.is_set()
                if os.path.exists(self.video):
                    with open(self.video, "rb") as f:
                        f.seek(pos)
                        data = f.read()
                    if data:
                        self.proc.stdin.write(data)
                        self.proc.stdin.flush()
                        pos += len(data)
                if finished:
                    break
                self.done.wait(0.25)
        except (OSError, ValueError) as e:  # ffmpeg went away
            self.error = e
        finally:
            try:
                self.proc.stdin.close()
            except OSError:
                pass

    def read(self):
        try:
            for t, frame in P.read_samples(self.proc.stdout):
                self.finder.feed(t, frame)
        except Exception as e:
            self.error = e

    def finish(self):
        self.done.set()
        self.feeder.join()
        self.reader.join()
        self.proc.wait()
        if self.error:
            raise RuntimeError(f"live screenshots failed: {self.error}")
        path = os.path.join(self.out, "live_shots.json")
        with open(path, "w") as f:
            json.dump({"times": self.finder.finish()}, f)
        return path

    def cancel(self):
        self.done.set()
        self.proc.kill()


def handle(job):
    jid, op = job.get("id"), job.get("op")
    try:
        if op == "shots_start":
            LIVE[jid] = LiveShots(job["video"], job["out"], float(job.get("threshold") or 0.02),
                                  job.get("mask"), int(job.get("max_width") or 1600))
            return
        if op == "shots_finish":
            live = LIVE.pop(jid, None)
            if not live:
                return answer({"id": jid, "error": "no live screenshots for this clip"})
            t = time.time()
            path = live.finish()
            return answer({"id": jid, "live_shots": path, "samples": live.samples, "seconds": round(time.time() - t, 3)})
        if op == "shots_cancel":
            live = LIVE.pop(jid, None)
            if live:
                live.cancel()
            return
        args = P.build_parser().parse_args(job["args"])
        answer({"id": jid, "prompt": P.process(args)})
    except SystemExit as e:  # process_video's own "can't do this" exits
        answer({"id": jid, "error": str(e.code) if e.code not in (None, 0) else "process_video stopped"})
    except BaseException as e:
        answer({"id": jid, "error": f"{type(e).__name__}: {e}"})


def main():
    try:
        if os.environ.get("SHOW_AND_TELL_PRELOAD", "1") != "0":  # not needed when whisper.cpp transcribes
            P.load_model(os.environ.get("SHOW_AND_TELL_MODEL", "base"))
    except BaseException as e:  # no model yet (offline, not installed): jobs will say why
        print(f"Whisper not preloaded: {e}", file=sys.stderr)
    answer({"ready": True})
    for line in sys.stdin:
        try:
            job = json.loads(line)
        except ValueError:
            continue
        threading.Thread(target=handle, args=(job,), daemon=True).start()
    for live in LIVE.values():
        live.cancel()


if __name__ == "__main__":
    main()
