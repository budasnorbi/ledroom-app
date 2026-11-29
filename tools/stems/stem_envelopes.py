"""
Stem envelopes for LEDroom's show generator.

Splits songs into stems with Demucs (htdemucs: drums, bass, other, vocals) on
the GPU and keeps only compact level envelopes, not the stem audio:
  drums  -> kick (< 150 Hz), snare (1-5 kHz), hat (> 7 kHz) band levels
  bass, vocals, other -> overall level
Each envelope is FPS values per second, one byte per value: 0 = -60 dBFS or
quieter, 255 = 0 dBFS. The app lines them up with the song's beat grid.

Usage:
  python stem_envelopes.py SONG_AUDIO OUT.json
  python stem_envelopes.py --batch LIST.json      # [{"path": ..., "out": ...}, ...]
Songs whose output exists already are skipped in batch mode.
"""

import argparse
import base64
import json
import os
import subprocess
import sys
import time

import numpy as np
import torch
from demucs.apply import apply_model
from demucs.pretrained import get_model

FPS = 100
FLOOR_DB = -60.0
# drum bands (Hz): kick, snare / clap, hi-hats
BANDS = {"kick": (30, 150), "snare": (1000, 5000), "hat": (7000, 16000)}
FFT = 2048


def load_audio(path: str, rate: int) -> np.ndarray:
    """Decoded stereo float32 samples (2, n) via ffmpeg (any format rekordbox plays)."""
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", path, "-ac", "2", "-ar", str(rate), "-f", "f32le", "-"],
        check=True,
        capture_output=True,
    ).stdout
    return np.frombuffer(raw, dtype=np.float32).reshape(-1, 2).T.copy()


def to_bytes(db: np.ndarray) -> str:
    """dB values as base64 bytes (FLOOR_DB..0 dBFS -> 0..255)."""
    scaled = np.clip((db - FLOOR_DB) / -FLOOR_DB, 0, 1) * 255
    return base64.b64encode(scaled.round().astype(np.uint8).tobytes()).decode()


def level_db(mono: np.ndarray, hop: int) -> np.ndarray:
    """RMS level per hop in dBFS."""
    frames = len(mono) // hop
    power = (mono[: frames * hop].reshape(frames, hop) ** 2).mean(axis=1)
    return 10 * np.log10(power + 1e-12)


def band_db(mono: np.ndarray, hop: int, rate: int) -> dict:
    """Level per hop in dBFS of each drum band (STFT on the GPU)."""
    x = torch.from_numpy(mono).to("cuda")
    spec = torch.stft(x, FFT, hop_length=hop, window=torch.hann_window(FFT, device="cuda"), return_complex=True)
    power = spec.abs().pow(2)  # (bins, frames)
    freqs = torch.fft.rfftfreq(FFT, 1 / rate).to("cuda")
    out = {}
    frames = len(mono) // hop
    for name, (lo, hi) in BANDS.items():
        sel = (freqs >= lo) & (freqs < hi)
        # Hann window power normalisation, so a full-scale sine reads about 0 dBFS
        band = power[sel].sum(dim=0) * 2 / (FFT * FFT * 0.375)
        out[name] = (10 * torch.log10(band + 1e-12)).cpu().numpy()[:frames]
    return out


def process(model, path: str, out: str) -> float:
    started = time.time()
    rate = model.samplerate
    wav = torch.from_numpy(load_audio(path, rate))
    # Demucs works on normalised audio; undo it on the stems so levels stay absolute
    ref = wav.mean(0)
    mean, std = ref.mean(), ref.std() + 1e-8
    with torch.no_grad():
        sources = apply_model(model, ((wav - mean) / std)[None], device="cuda", split=True, overlap=0.25)[0]
    sources = sources * std + mean
    hop = rate // FPS
    stems = {}
    for name, source in zip(model.sources, sources):
        mono = source.mean(0).cpu().numpy()
        if name == "drums":
            stems["drums"] = {k: to_bytes(v) for k, v in band_db(mono, hop, rate).items()}
            stems["drums"]["level"] = to_bytes(level_db(mono, hop))
        else:
            stems[name] = {"level": to_bytes(level_db(mono, hop))}
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        json.dump({"version": 1, "fps": FPS, "floorDb": FLOOR_DB, "model": "htdemucs", "stems": stems}, f)
    return time.time() - started


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("audio", nargs="?")
    parser.add_argument("out", nargs="?")
    parser.add_argument("--batch")
    args = parser.parse_args()
    # song paths may hold any character; a redirected Windows console log is cp1252
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if not torch.cuda.is_available():
        sys.exit("CUDA GPU not available")
    model = get_model("htdemucs")
    model.eval()
    if args.batch:
        with open(args.batch, encoding="utf-8") as f:
            jobs = json.load(f)
        todo = [j for j in jobs if not os.path.exists(j["out"])]
        print(f"{len(todo)} of {len(jobs)} songs to split", flush=True)
        for n, job in enumerate(todo, 1):
            try:
                secs = process(model, job["path"], job["out"])
                print(f"[{n}/{len(todo)}] {secs:.1f}s {job['path']}", flush=True)
            except Exception as e:  # one bad file must not stop the batch
                print(f"[{n}/{len(todo)}] FAILED {job['path']}: {e}", flush=True)
    else:
        print(f"{process(model, args.audio, args.out):.1f}s")


if __name__ == "__main__":
    main()
