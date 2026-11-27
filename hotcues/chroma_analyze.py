"""Measure harmonic/vocal content so repeated sections (breakdown 2 vs breakdown 1) can be matched.

Usage:
  python chroma_analyze.py <file list .txt> [more lists ...]

For each audio file it writes ai-cache/chroma/<name>.npz with, at FPS frames/second:
  chroma  12 x N  CENS chroma (melody / vocal pitch content, robust to loudness)
  mfcc    13 x N  timbre
Already-analysed files are skipped.
"""
import os
import sys
import time

import librosa
import numpy as np

CACHE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "ai-cache", "chroma")
SR = 22050
HOP = 2048
FPS = SR / HOP


def analyse(path):
    y, _ = librosa.load(path, sr=SR, mono=True)
    chroma = librosa.feature.chroma_cens(y=y, sr=SR, hop_length=HOP)
    mfcc = librosa.feature.mfcc(y=y, sr=SR, hop_length=HOP, n_mfcc=13)
    n = min(chroma.shape[1], mfcc.shape[1])
    return {"chroma": chroma[:, :n].astype(np.float32), "mfcc": mfcc[:, :n].astype(np.float32)}


def main(lists):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    files = []
    for lp in lists:
        with open(lp, encoding="utf-8") as f:
            files += [line.strip() for line in f if line.strip()]
    files = list(dict.fromkeys(files))
    os.makedirs(CACHE, exist_ok=True)
    done = 0
    for i, path in enumerate(files, 1):
        name = os.path.splitext(os.path.basename(path))[0]
        out = os.path.join(CACHE, name + ".npz")
        if os.path.exists(out):
            continue
        t0 = time.time()
        try:
            np.savez_compressed(out, fps=FPS, **analyse(path))
            done += 1
            print(f"[{i}/{len(files)}] {time.time() - t0:.0f}s  {name}", flush=True)
        except Exception as e:
            print(f"[{i}/{len(files)}] FAILED {name}: {e}", flush=True)
    print(f"finished, analysed {done} new tracks")


if __name__ == "__main__":
    main(sys.argv[1:])
