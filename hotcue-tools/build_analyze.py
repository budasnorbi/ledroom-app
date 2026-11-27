"""Measure build-up signals (risers, snare rolls, filter sweeps, kick drop-outs) from the full mix.

Run with the AI venv:
  .venv-ai/Scripts/python build_analyze.py <file list .txt>

For each audio file it writes ai-cache/build/<name>.npz with these curves at FPS frames/second:
  low      energy below 150 Hz (kick + bass)
  high     energy above 4 kHz (hats, snare roll noise, white-noise risers)
  centroid spectral centroid in Hz (rises during filter sweeps)
  onset    onset strength of the full mix (drum hit density)
  honset   onset strength above 2 kHz (snare/hat hit density; rolls speed up)
Already-analysed files are skipped.
"""
import os
import sys
import time

import librosa
import numpy as np

CACHE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "ai-cache", "build")
SR = 22050
HOP = 512
FPS = SR / HOP


def analyse(path):
    y, _ = librosa.load(path, sr=SR, mono=True)
    S = np.abs(librosa.stft(y, n_fft=2048, hop_length=HOP)) ** 2
    freqs = librosa.fft_frequencies(sr=SR, n_fft=2048)
    low = S[freqs < 150].sum(axis=0)
    high = S[freqs > 4000].sum(axis=0)
    centroid = librosa.feature.spectral_centroid(S=np.sqrt(S), sr=SR)[0]
    mel = librosa.power_to_db(librosa.feature.melspectrogram(S=S, sr=SR, n_mels=64))
    mel_f = librosa.mel_frequencies(n_mels=64, fmax=SR / 2)
    onset = librosa.onset.onset_strength(S=mel, sr=SR)
    honset = librosa.onset.onset_strength(S=mel[mel_f > 2000], sr=SR)
    n = min(len(low), len(onset))
    return {k: v[:n].astype(np.float32) for k, v in
            dict(low=low, high=high, centroid=centroid, onset=onset, honset=honset).items()}


def main(list_path):
    with open(list_path, encoding="utf-8") as f:
        files = [line.strip() for line in f if line.strip()]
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
    main(sys.argv[1])
