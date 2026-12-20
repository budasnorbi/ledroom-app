"""Deeper music analysis for show generation: allin1 (beats, sections with labels,
Demucs stems) plus, per beat of rekordbox's grid, 3-band energy, stem activity and
hits on 16th-note slots. Usage: deep_analyse.py song.json out.json work_dir"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
import natten_shim  # noqa: E402

natten_shim.install()

import allin1  # noqa: E402
import librosa  # noqa: E402
import numpy as np  # noqa: E402

def main():
    song = json.load(open(sys.argv[1]))
    out_path, work = sys.argv[2], sys.argv[3]
    beat_s = np.array([b["ms"] for b in song["beats"]]) / 1000.0
    beat_len = np.median(np.diff(beat_s))
    edges = np.append(beat_s, beat_s[-1] + beat_len)

    res = allin1.analyze(song["path"], out_dir=os.path.join(work, "struct"),
                         demix_dir=os.path.join(work, "demix"), spec_dir=os.path.join(work, "spec"),
                         keep_byproducts=True, device="cuda", multiprocess=False)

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


    y, _ = librosa.load(song["path"], sr=SR, mono=True)
    S = np.abs(librosa.stft(y, n_fft=2048, hop_length=HOP)) ** 2
    freqs = librosa.fft_frequencies(sr=SR, n_fft=2048)
    times = librosa.frames_to_time(np.arange(S.shape[1]), sr=SR, hop_length=HOP)
    BANDS = {"low": (20, 150), "mid": (150, 2500), "high": (4000, 11000)}
    bands, hits = {}, {}
    slot_edges = np.concatenate([np.linspace(edges[i], edges[i + 1], 5)[:-1] for i in range(len(beat_s))]
                                + [[edges[-1]]])
    for name, (lo, hi) in BANDS.items():
        e = S[(freqs >= lo) & (freqs < hi)].sum(0)
        bands[name] = scale(per_beat(e, times)).round(3).tolist()
        # onset strength in the band: rise of its log energy, its peak per 16th-note slot
        flux = np.maximum(0, np.diff(np.log(e + 1e-9), prepend=np.log(e[0] + 1e-9)))
        slot = np.searchsorted(slot_edges, times, side="right") - 1
        peaks = np.zeros(len(slot_edges) - 1)
        np.maximum.at(peaks, slot[(slot >= 0) & (slot < len(peaks))], flux[(slot >= 0) & (slot < len(peaks))])
        hits[name] = np.clip(peaks / (np.percentile(peaks, 98) + 1e-9), 0, 1).round(2).tolist()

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

    json.dump({
        "allin1": {"bpm": res.bpm, "beats": res.beats, "downbeats": res.downbeats,
                   "segments": [{"start": s.start, "end": s.end, "label": s.label} for s in res.segments]},
        "bands": bands,
        "hits16": hits,
        "stems": stems,
    }, open(out_path, "w"))
    print("segments:", [(round(s.start, 1), s.label) for s in res.segments])


if __name__ == "__main__":
    main()
