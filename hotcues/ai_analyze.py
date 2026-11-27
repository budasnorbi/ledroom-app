"""Run All-In-One (allin1) structure analysis + Demucs stem loudness on tracks.

Run with the AI venv:
  .venv-ai/Scripts/python ai_analyze.py <file list .txt>

For each audio file it writes, under ai-cache/:
  struct/<name>.json   allin1 result (bpm, beats, downbeats, segments)
  stems/<name>.npz     per-stem RMS loudness at 10 frames/second (bass, drums, other, vocals)
The large separated stem audio is deleted after the loudness is measured.
Already-analysed files are skipped, so the run can be restarted.
"""
import os
import shutil
import sys
import time

import numpy as np
import soundfile as sf

import allin1

CACHE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "ai-cache")
FPS = 10


def stem_loudness(stem_dir):
    out = {}
    for stem in ("bass", "drums", "other", "vocals"):
        audio, sr = sf.read(os.path.join(stem_dir, f"{stem}.wav"), dtype="float32")
        mono = audio.mean(axis=1) if audio.ndim > 1 else audio
        hop = sr // FPS
        n = len(mono) // hop
        frames = mono[: n * hop].reshape(n, hop)
        out[stem] = np.sqrt((frames ** 2).mean(axis=1))
    return out


def main(list_path):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    with open(list_path, encoding="utf-8") as f:
        files = [line.strip() for line in f if line.strip()]
    os.makedirs(os.path.join(CACHE, "stems"), exist_ok=True)
    done = 0
    for i, path in enumerate(files, 1):
        name = os.path.splitext(os.path.basename(path))[0]
        stems_out = os.path.join(CACHE, "stems", name + ".npz")
        struct_out = os.path.join(CACHE, "struct", name + ".json")
        if os.path.exists(stems_out) and os.path.exists(struct_out):
            continue
        t0 = time.time()
        try:
            allin1.analyze(path, out_dir=os.path.join(CACHE, "struct"),
                           demix_dir=os.path.join(CACHE, "demix"), spec_dir=os.path.join(CACHE, "spec"),
                           device="cuda", keep_byproducts=True)
            stem_dir = os.path.join(CACHE, "demix", "htdemucs", name)
            np.savez_compressed(stems_out, fps=FPS, **stem_loudness(stem_dir))
            shutil.rmtree(stem_dir, ignore_errors=True)
            spec = os.path.join(CACHE, "spec", name + ".npy")
            if os.path.exists(spec):
                os.remove(spec)
            done += 1
            print(f"[{i}/{len(files)}] {time.time() - t0:.0f}s  {name}", flush=True)
        except Exception as e:
            print(f"[{i}/{len(files)}] FAILED {name}: {e}", flush=True)
    print(f"finished, analysed {done} new tracks")


if __name__ == "__main__":
    main(sys.argv[1])
