"""Deeper music analysis for show generation: allin1 (beats, sections with labels,
Demucs stems) plus, per beat of rekordbox's grid, 3-band energy, stem activity and
hits on 16th-note slots (music_facts.py). Usage: deep_analyse.py song.json out.json work_dir"""
import glob
import json
import os
import shutil
import subprocess
import sys

sys.path.insert(0, os.path.dirname(__file__))
import natten_shim  # noqa: E402

natten_shim.install()

import allin1  # noqa: E402
import librosa  # noqa: E402
import numpy as np  # noqa: E402
import torch  # noqa: E402
import music_facts  # noqa: E402


def seeded(run):
    """demucs moves the song by a random bit before it splits it: with a fixed one, a song analysed
    again gets the same show (25433969's builds started one or two bars apart)."""
    start = "import random, runpy; random.seed(0); runpy.run_module('demucs.separate', run_name='__main__')"

    def call(argv, **options):
        if argv[1:3] == ["-m", "demucs.separate"]:
            argv = [argv[0], "-c", start, *argv[3:]]
        return run(argv, **options)
    return call


def clear(work):
    """The song's copy, stems and spectrograms: 200 MB a song, and --reuse needs only the JSON."""
    for copy in glob.glob(os.path.join(glob.escape(work), "audio.*")):
        os.remove(copy)
    for name in ("demix", "spec"):
        shutil.rmtree(os.path.join(work, name), ignore_errors=True)


def main():
    song = json.load(open(sys.argv[1], encoding="utf-8"))  # paths can hold any letter
    out_path, work = sys.argv[2], sys.argv[3]
    beat_s = np.array([b["ms"] for b in song["beats"]]) / 1000.0
    beat_len = np.median(np.diff(beat_s))
    edges = np.append(beat_s, beat_s[-1] + beat_len)

    # a plain name: demucs names its folder after the song, and Windows can't write into "Title ".
    # Decoded by ffmpeg, as the app plays it: demucs' own reader keeps the 25 ms of silence encoders
    # put before an MP3, and every hit, note and voice came that much late on the beat grid
    audio = os.path.join(work, "audio.wav")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", song["path"], "-c:a", "pcm_f32le", audio], check=True)
    res = allin1.analyze(audio, out_dir=os.path.join(work, "struct"),
                         demix_dir=os.path.join(work, "demix"), spec_dir=os.path.join(work, "spec"),
                         keep_byproducts=True, multiprocess=False,
                         device="cuda" if torch.cuda.is_available() else "cpu",  # minutes instead of one
                         # else a song analysed before gives its old result and no stems
                         overwrite=True)

    SR = 22050
    HOP = 256


    def per_beat(values, times):
        """Mean of a frame series per beat."""
        out = np.zeros(len(beat_s))
        idx = np.searchsorted(edges, times, side="right") - 1
        for b in range(len(beat_s)):
            sel = values[idx == b]
            out[b] = sel.mean() if sel.size else 0.0
        return out


    def scale(x):
        """dB-like 0..1 against the song's own loud parts (30 dB range)."""
        db = 10 * np.log10(x + 1e-12)
        top = np.percentile(db, 95)
        return np.clip(1 - (top - db) / 30, 0, 1)


    y, _ = librosa.load(audio, sr=SR, mono=True)
    S = np.abs(librosa.stft(y, n_fft=2048, hop_length=HOP)) ** 2
    freqs = librosa.fft_frequencies(sr=SR, n_fft=2048)
    times = librosa.frames_to_time(np.arange(S.shape[1]), sr=SR, hop_length=HOP)
    BANDS = {"low": (20, 150), "mid": (150, 2500), "high": (4000, 11000)}
    bands = {}
    for name, (lo, hi) in BANDS.items():
        e = S[(freqs >= lo) & (freqs < hi)].sum(0)
        bands[name] = scale(per_beat(e, times)).round(3).tolist()

    # stem activity per beat from the Demucs stems allin1 made
    stems = {}
    stem_dir = None
    for root, _, files in os.walk(os.path.join(work, "demix")):
        if "vocals.wav" in files:
            stem_dir = root
    for name in ("vocals", "drums", "bass", "other"):
        if stem_dir:
            s, _ = librosa.load(os.path.join(stem_dir, f"{name}.wav"), sr=SR, mono=True)
            rms = librosa.feature.rms(y=s, frame_length=2048, hop_length=HOP)[0] ** 2
            t = librosa.frames_to_time(np.arange(rms.size), sr=SR, hop_length=HOP)
            stems[name] = scale(per_beat(rms, t)).round(3).tolist()

    # kept on request (nas/worker.py): the facts can be measured again without the graphics card
    keep = os.environ.get("SHOW_GEN_STEMS")
    if keep:
        for name in ("vocals", "drums", "bass", "other"):
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", os.path.join(stem_dir, f"{name}.wav"),
                            os.path.join(keep, f"{name}.flac")], check=True)

    json.dump({
        "version": 2,  # ANALYSIS in run.mjs: raise both when a song must be analysed again
        "allin1": {"bpm": res.bpm, "beats": res.beats, "downbeats": res.downbeats,
                   "segments": [{"start": s.start, "end": s.end, "label": s.label} for s in res.segments]},
        "bands": bands,
        "stems": stems,
        "facts": music_facts.facts(stem_dir, beat_s),
    }, open(out_path, "w"))
    print("segments:", [(round(s.start, 1), s.label) for s in res.segments])


if __name__ == "__main__":
    subprocess.run = seeded(subprocess.run)  # allin1 starts it
    clear(sys.argv[3])  # a stopped run's: allin1 takes files that are there, also half-written ones
    try:
        main()
    finally:
        clear(sys.argv[3])
