#!/usr/bin/env python3
"""Claude's voice: Kokoro-82M (Apache 2.0), kept loaded for a whole conversation, like pipeline_server.py
keeps Whisper. record.py starts it in the venv on the first /api/tts request and sends one job per line:

  {"id": 3, "text": "One sentence.", "voice": "af_heart", "speed": 1.05, "out": "/path/3.wav"}
      -> {"id": 3, "path": "/path/3.wav", "secs": 2.4}   or   {"id": 3, "error": "..."}

The model lives in ~/.show-and-tell/models/kokoro (setup.sh downloads it). Jobs run one at a time;
the page asks for the next sentence while the current one plays.
"""
import json
import os
import sys

MODELS = os.path.join(os.environ.get("SHOW_AND_TELL_MODELS") or os.path.expanduser("~/.show-and-tell/models"), "kokoro")


def main():
    from kokoro_onnx import Kokoro
    import soundfile as sf
    k = Kokoro(os.path.join(MODELS, "kokoro-v1.0.int8.onnx"), os.path.join(MODELS, "voices-v1.0.bin"))
    print(json.dumps({"ready": True}), flush=True)
    for line in sys.stdin:
        try:
            job = json.loads(line)
        except ValueError:
            continue
        try:
            samples, rate = k.create(job["text"], voice=job.get("voice") or "af_heart",
                                     speed=float(job.get("speed") or 1.05), lang="en-us")
            sf.write(job["out"], samples, rate)
            print(json.dumps({"id": job["id"], "path": job["out"], "secs": round(len(samples) / rate, 3)}), flush=True)
        except Exception as e:  # noqa: BLE001 (a bad sentence mustn't stop the voice)
            print(json.dumps({"id": job.get("id"), "error": str(e)[:200]}), flush=True)


if __name__ == "__main__":
    main()
