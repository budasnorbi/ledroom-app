"""Hot cue predictor v2: a learned candidate scorer.

For every slot, each track gets a list of candidate positions (phrase starts and
fixed bar offsets from them). Each candidate is described by features: phrase
labels around it, position in the track, loudness and bass change, and distance
to the predicted drop. A gradient-boosted classifier per slot learns which
candidate the user picks. Prediction takes the best candidate per slot, in
order, so later slots can use the predicted drops.

Usage:
  python predict2.py eval  [--db PATH] [--folds 10] [--ai | --ai-tracks]
  python predict2.py curve [--db PATH] [--ai]
  python predict2.py train --db PATH      (train on all cued tracks, save to models/)

--rb-extra adds rekordbox's 3-band waveform (PWV7) and vocal detection (PVDI).
--ai adds All-In-One section labels and Demucs stem loudness (run ai_analyze.py
first). --ai-tracks runs without AI features but on the same analysed tracks, for
a fair before/after comparison.
"""
import json
import os
import random
import sys
from collections import Counter

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier

from phrases import load_tracks

BAR = 4
LABELS = ["intro", "up", "down", "chorus", "outro", "verse", "bridge"]
OFFSETS = (-16, -8, -4, 0, 8, 16)  # bars from each phrase start
NAMES = {1: "start", 2: "breakdown 1", 3: "build 1", 4: "drop 1",
         5: "outro", 6: "breakdown 2", 7: "build 2", 8: "drop 2"}
# slot -> (anchor slot used for the "distance" feature, allowed side of the anchor)
ANCHOR = {4: None, 8: 4, 3: 4, 2: 4, 7: 8, 6: 8, 5: 8}
ORDER = [4, 8, 3, 2, 7, 6, 5]
OPTIONAL = {3, 7}  # builds may be absent


# ---------- candidates and features ----------

CANDS = "phrase"  # phrase | anchor (adds every 4 bars within 48 bars of the slot's anchor)


BUILD_RULE = True  # builds exactly 32 beats before their drop (user's drop-switch convention, 2026-11-13)


def candidates(t, slot=None, p=None):
    if BUILD_RULE and slot in (3, 7) and p and p.get(ANCHOR[slot]):
        a = p[ANCHOR[slot]]
        return [b for b in (a - 32,) if 1 <= b < t.end_beat]
    starts = [x[0] for x in t.phrases]
    c = {s + o * BAR for s in starts for o in OFFSETS}
    if CANDS == "anchor" and slot is not None and p and ANCHOR.get(slot) and p.get(ANCHOR[slot]):
        a = p[ANCHOR[slot]]
        c |= {a + k * 4 * BAR for k in range(-12, 13)}
    if AI_CANDS and USE_AI and slot in AI_CAND_SLOTS:
        a = ai_data(t)
        if a:
            for sec, _lab in a["segments"]:
                x = t.beat_of(sec)
                if not any(abs(x - y) <= 1 for y in c):
                    c.add(x)
    return sorted(b for b in c if 1 <= b < t.end_beat)


# Also offer the AI (allin1) section boundaries as candidate positions. Most cues that sit off the
# rekordbox phrase grid sit on one of these. Tested 2026-11-15 on 377 tracks, 3 fold seeds:
# 86.4% -> 87.0% exact, 1.46 -> 1.42 edits per track (outro 77 -> 80%, drop 2 88.6 -> 90%).
# It did not help drop 1 or breakdown 1, so it is limited to these slots.
AI_CANDS = True
AI_CAND_SLOTS = {5, 6, 8}


def phrase_at(t, b):
    idx = 0
    for i, p in enumerate(t.phrases):
        if p[0] <= b + 1:
            idx = i
    return idx


def onehot(label):
    return [float(label == x) for x in LABELS]


def track_cache(t):
    if hasattr(t, "_cache"):
        return t._cache
    blocks = [t.phrases[i][0] for i in range(1, len(t.phrases))
              if t.phrases[i][1] == "chorus" and t.phrases[i - 1][1] not in ("chorus", "intro")]
    mean_e = max(t.energy(1, t.end_beat), 1e-6)
    mean_b = np.maximum(t.band_energy(1, t.end_beat), 1e-6)
    t._cache = (blocks, mean_e, mean_b)
    return t._cache


AI_CACHE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "ai-cache")
AI_LABELS = ["intro", "verse", "chorus", "inst", "break", "bridge", "solo", "outro", "start", "end"]
STEMS = ("bass", "drums", "other", "vocals")
USE_AI = False
NO_AI_SLOTS = {5}  # outro scored worse with AI features in testing


def ai_data(t):
    """allin1 segments + stem loudness for a track, or None if not analysed."""
    if hasattr(t, "_ai"):
        return t._ai
    name = os.path.splitext(os.path.basename(t.content.FolderPath))[0]
    sp, st = os.path.join(AI_CACHE, "struct", name + ".json"), os.path.join(AI_CACHE, "stems", name + ".npz")
    t._ai = None
    if os.path.exists(sp) and os.path.exists(st):
        with open(sp, encoding="utf-8") as f:
            s = json.load(f)
        z = np.load(st)
        stems = {k: z[k] for k in STEMS}
        t._ai = {"segments": [(seg["start"], seg["label"]) for seg in s["segments"]],
                 "stems": stems, "fps": int(z["fps"]),
                 "mean": {k: max(float(v.mean()), 1e-6) for k, v in stems.items()}}
    return t._ai


def ai_features(t, b):
    a = ai_data(t)
    n = 1 + 2 * len(AI_LABELS) + 2 + len(STEMS) * 4
    if a is None:
        return [0.0] * n
    sec = t.sec_of(b)
    segs = a["segments"]
    i = max([k for k, s in enumerate(segs) if s[0] <= sec + 0.25], default=0)
    cur, prev = segs[i][1], segs[i - 1][1] if i > 0 else "none"
    near = min(abs(s[0] - sec) for s in segs)
    beat_len = 60.0 / max(t.content.BPM / 100, 1)
    f = [1.0] + [float(cur == x) for x in AI_LABELS] + [float(prev == x) for x in AI_LABELS]
    f += [float(near <= beat_len * 1.1), near / beat_len]
    fps = a["fps"]
    for k in STEMS:
        v = a["stems"][k]
        for bars in (4, 8):
            w = int(bars * 4 * beat_len * fps)
            j = int(sec * fps)
            before = float(v[max(j - w, 0):j].mean()) if j > 0 else 0.0
            after = float(v[j:j + w].mean()) if j < len(v) else 0.0
            f += [after / max(before, 1e-6 * a["mean"][k] + 1e-9) if before > 0 else 0.0, after / a["mean"][k]]
    return f


USE_RB_EXTRA = False
VOCAL_FPS = 44100 / 2048


def rb_extra_features(t, b):
    """rekordbox 3-band waveform (PWV7) and vocal detection (PVDI) around a beat."""
    n = 1 + 3 * 2 * 2 + 2 * 2
    if t.bands3 is None or t.vocal is None:
        return [0.0] * n
    if not hasattr(t, "_rbmean"):
        t._rbmean = (np.maximum(t.bands3.mean(axis=0), 1e-6), max(float(t.vocal.mean()), 1e-6))
    bmean, vmean = t._rbmean
    sec = t.sec_of(b)
    beat_len = 60.0 / max(t.content.BPM / 100, 1)
    f = [1.0]
    for bars in (4, 8):
        w = bars * 4 * beat_len
        i, j = int(sec * 150), int(w * 150)
        before = t.bands3[max(i - j, 0):i].mean(axis=0) if i > 0 else np.zeros(3)
        after = t.bands3[i:i + j].mean(axis=0) if i < len(t.bands3) else np.zeros(3)
        f += list(after / np.maximum(before, 1e-6)) + list(after / bmean)
        vi, vj = int(sec * VOCAL_FPS), int(w * VOCAL_FPS)
        vb = float(t.vocal[max(vi - vj, 0):vi].mean()) if vi > 0 else 0.0
        va = float(t.vocal[vi:vi + vj].mean()) if vi < len(t.vocal) else 0.0
        f += [va / vmean, (va - vb) / vmean]
    return f


USE_BUILD = False
BUILD_SLOTS = None  # None = all slots
BUILD_CURVES = ("low", "high", "centroid", "onset", "honset")


def build_data(t):
    """Build-up curves from build_analyze.py, normalised by the track mean, or None."""
    if hasattr(t, "_build"):
        return t._build
    name = os.path.splitext(os.path.basename(t.content.FolderPath))[0]
    p = os.path.join(AI_CACHE, "build", name + ".npz")
    t._build = None
    if os.path.exists(p):
        z = np.load(p)
        t._build = {"fps": float(z["fps"]),
                    **{k: z[k] / max(float(z[k].mean()), 1e-9) for k in BUILD_CURVES}}
    return t._build


def build_features(t, b):
    """Riser / roll / sweep / kick drop-out signals in the bars just before a beat."""
    n = 1 + len(BUILD_CURVES) * 5
    d = build_data(t)
    if d is None:
        return [0.0] * n
    fps = d["fps"]
    beat_len = 60.0 / max(t.content.BPM / 100, 1)
    j = int(t.sec_of(b) * fps)
    bar = beat_len * 4 * fps

    def seg(a, z):
        return slice(max(int(j + a * bar), 0), max(int(j + z * bar), 0))

    f = [1.0]
    for k in BUILD_CURVES:
        v = d[k]
        pre8 = v[seg(-8, 0)]
        if len(pre8) > 8:
            x = np.linspace(0, 1, len(pre8))
            slope = float(np.polyfit(x, pre8, 1)[0])
        else:
            slope = 0.0
        last2 = float(v[seg(-2, 0)].mean()) if len(v[seg(-2, 0)]) else 0.0
        early = float(v[seg(-8, -2)].mean()) if len(v[seg(-8, -2)]) else 0.0
        last_beat = float(v[seg(-0.25, 0)].mean()) if len(v[seg(-0.25, 0)]) else 0.0
        after = float(v[seg(0, 4)].mean()) if len(v[seg(0, 4)]) else 0.0
        f += [slope, last2 / max(early, 1e-3), last2, last_beat / max(last2, 1e-3), after / max(last2, 1e-3)]
    return f


def features(t, b, anchor, slot=None):
    ai_on = USE_AI and slot not in NO_AI_SLOTS
    build_on = USE_BUILD and (BUILD_SLOTS is None or slot in BUILD_SLOTS)
    key = (b, ai_on, build_on, USE_RB_EXTRA)
    cache = t.__dict__.setdefault("_fcache", {})
    if key not in cache:
        cache[key] = _features_fixed(t, b, ai_on, build_on)
    head, tail = cache[key]
    return head + [((b - anchor) / BAR) if anchor else 0.0, float(anchor is not None)] + tail


def _features_fixed(t, b, ai_on, build_on):
    blocks, mean_e, mean_b = track_cache(t)
    i = phrase_at(t, b)
    start, lab, ln = t.phrases[i]
    prev = t.phrases[i - 1] if i > 0 else (0, "none", 0)
    nxt = t.phrases[i + 1] if i + 1 < len(t.phrases) else (t.end_beat, "none", 0)
    f = [b / t.end_beat, (t.end_beat - b) / BAR, float(abs(start - b) <= 1), (b - start) / BAR,
         ln / BAR, prev[2] / BAR, nxt[2] / BAR, i, len(t.phrases) - i, float(t.mood)]
    f += onehot(lab) + onehot(prev[1]) + onehot(nxt[1])
    for bars in (4, 8, 16):
        before = t.energy(b - bars * BAR, b)
        after = t.energy(b, b + bars * BAR)
        f += [after / max(before, 1e-6), after / mean_e, before / mean_e]
        bb = t.band_energy(b - bars * BAR, b)
        ba = t.band_energy(b, b + bars * BAR)
        f += list(ba / np.maximum(bb, 1e-6)) + list(ba / mean_b)
    before_blocks = [x for x in blocks if x <= b + 1]
    f += [len(before_blocks), float(any(abs(x - b) <= 1 for x in blocks)),
          ((b - before_blocks[-1]) / BAR) if before_blocks else -1,
          (min([x for x in blocks if x > b + 1], default=t.end_beat) - b) / BAR]
    tail = []
    if ai_on:
        tail += ai_features(t, b)
    if USE_RB_EXTRA:
        tail += rb_extra_features(t, b)
    if build_on:
        tail += build_features(t, b)
    return f, tail


def allowed(slot, b, p, t):
    """Order constraints between slots."""
    if any(v == b for s, v in p.items() if s != slot and v is not None):
        return False  # two hot cues can never share a beat
    if slot == 4:
        return b > t.phrases[0][0] + 4 * BAR
    if slot == 8:
        return p.get(4) is not None and b >= p[4] + 16 * BAR
    if slot in (2, 3):
        return p.get(4) is not None and p[4] - 48 * BAR <= b < p[4] and (slot == 3 or b < p.get(3, 10**9))
    if slot in (6, 7):
        lo = p.get(4, 0)
        if slot == 6 and p.get(4) is not None and b < p[4] + DROP_TO_BREAKDOWN:
            return False
        return p.get(8) is not None and max(lo, p[8] - 48 * BAR) < b < p[8] and (slot == 7 or b < p.get(7, 10**9))
    if slot == 5:
        ref = p.get(8) if p.get(8) is not None else p.get(4)
        return ref is not None and b > ref
    return True


def anchor_of(slot, p):
    if slot == 5:  # outro: after drop 2, or after drop 1 on single-drop tracks
        return p.get(8) if p.get(8) is not None else p.get(4)
    return p.get(ANCHOR[slot]) if ANCHOR[slot] else None


def slot_extra(slot, p):
    return [float(p.get(8) is not None)] if slot == 5 else []


# ---------- training ----------

USE_SIM = False
SIM_REF = {6: 2, 8: 4, 5: 1}  # slot -> earlier slot whose section it usually repeats


def beat_sync(t):
    """Chroma and MFCC averaged per beat (rows unit-normalised), or None if not analysed."""
    if hasattr(t, "_bsync"):
        return t._bsync
    t._bsync = None
    name = os.path.splitext(os.path.basename(t.content.FolderPath))[0]
    path = os.path.join(AI_CACHE, "chroma", name + ".npz")
    if os.path.exists(path):
        z = np.load(path)
        fps = float(z["fps"])
        idx = np.clip((t.beat_times * fps).astype(int), 0, z["chroma"].shape[1] - 1)
        out = []
        for key in ("chroma", "mfcc"):
            m = z[key]
            if key == "mfcc":
                m = m - m.mean(axis=1, keepdims=True)
            seg = np.add.reduceat(m, idx, axis=1).T  # beats x dims
            seg /= np.maximum(np.linalg.norm(seg, axis=1, keepdims=True), 1e-9)
            out.append(seg)
        t._bsync = out
    return t._bsync


def sim_features(t, b, p, slot):
    if not USE_SIM or slot not in SIM_REF:
        return []
    bs = beat_sync(t)
    ref = p.get(SIM_REF[slot])
    if bs is None or ref is None:
        return [0.0] * 4
    chroma, mfcc = bs
    n = len(chroma)
    f = [1.0]
    for m, length in ((chroma, 32), (chroma, 16), (mfcc, 32)):
        a0, b0 = ref - 1, b - 1
        L = min(length, n - a0, n - b0)
        f.append(float((m[a0:a0 + L] * m[b0:b0 + L]).sum(axis=1).mean()) if L > 0 and a0 >= 0 and b0 >= 0 else 0.0)
    return f


def rows_for(t, slot, p):
    anchor = anchor_of(slot, p)
    cands = [b for b in candidates(t, slot, p) if allowed(slot, b, p, t)]
    truth = t.cues.get(slot)
    if truth is not None and not (BUILD_RULE and slot in (3, 7))             and not any(abs(b - truth) <= 1 for b in cands) and allowed(slot, truth, p, t):
        cands.append(truth)  # training only sees off-grid cues this way
    return cands, [features(t, b, anchor, slot) + sim_features(t, b, p, slot) + slot_extra(slot, p) for b in cands]


DROP2 = "model"  # always | model: decide per track whether there is a second drop (model tested better, 2026-11-13)
DROP2_TH = 0.5    # predicted probability of a drop 2 below this -> single-drop track


def drop2_row(t, p4, prob8, b8, n8):
    blocks, mean_e, _ = track_cache(t)
    end = t.end_beat
    f = [prob8, (b8 - p4) / BAR, (end - p4) / BAR, (end - b8) / BAR, end / BAR, p4 / end, n8,
         t.energy(p4, p4 + 32 * BAR) / mean_e, t.energy(p4 + 32 * BAR, end) / mean_e, t.jump(b8),
         sum(1 for x in blocks if x > p4 + 16 * BAR)]
    a = ai_data(t)
    if a:
        after = p4 + 16 * BAR
        f += [sum(1 for sec, lab in a["segments"] if lab == "chorus" and t.beat_of(sec) > after),
              sum(1 for sec, lab in a["segments"] if t.beat_of(sec) > after)]
        fps, beat = a["fps"], t.sec_of(min(after + 16 * BAR, end))
        d = a["stems"]["drums"]
        f.append(float(d[int(beat * fps):].mean() / a["mean"]["drums"]) if int(beat * fps) < len(d) else 0.0)
    else:
        f += [0.0, 0.0, 0.0]
    return f


def drop2_model(tracks, inner=5):
    """'Has a second drop?' classifier, trained on out-of-fold drop predictions."""
    pool = [t for t in tracks if 4 in t.cues]
    X, y = [], []
    for fold in folds(pool, inner, seed=3):
        test = set(fold)
        sub = train_slots([t for i, t in enumerate(pool) if i not in test], (4, 8), soft=False)
        for i in fold:
            t = pool[i]
            p = {1: t.phrases[0][0]}
            c4, f4 = rows_for_test(t, 4, p)
            if not c4:
                continue
            p[4] = c4[int(np.argmax(sub[4].predict_proba(f4)[:, 1]))]
            c8, f8 = rows_for_test(t, 8, p)
            if c8:
                pr = sub[8].predict_proba(f8)[:, 1]
                k = int(np.argmax(pr))
                X.append(drop2_row(t, p[4], float(pr[k]), c8[k], len(c8)))
            else:
                X.append(drop2_row(t, p[4], 0.0, t.end_beat, 0))
            y.append(int(8 in t.cues))
    return HistGradientBoostingClassifier(max_iter=150, learning_rate=0.05, max_leaf_nodes=7,
                                          random_state=0).fit(X, y)


def train(tracks):
    models = train_slots(tracks, ORDER)
    if DROP2 == "model":
        models["drop2"] = drop2_model(tracks)
    models["prior"] = spacing_prior(tracks)
    if PRESENCE == "always":
        models["threshold"] = {s: 0.0 for s in OPTIONAL}
        return models
    if PRESENCE == "model":
        models["presence"] = presence_models(tracks)
        return models
    # build presence: threshold on the best candidate score, chosen on the training tracks
    scores = {s: [] for s in OPTIONAL}
    for t in tracks:
        if 4 not in t.cues or 8 not in t.cues:
            continue
        for s in OPTIONAL:
            p = {k: v for k, v in t.cues.items() if k in (4, 8)}
            cands, feats = rows_for_test(t, s, p)
            best = max(models[s].predict_proba(feats)[:, 1]) if feats else 0.0
            scores[s].append((best, s in t.cues))
    models["threshold"] = {}
    for s, sc in scores.items():
        best_th = max((th for th in np.linspace(0, 0.6, 31)),
                      key=lambda th: sum((v >= th) == has for v, has in sc))
        models["threshold"][s] = best_th
    return models

SOFT_ANCHORS = False  # train dependent slots on out-of-fold predicted drops instead of the true ones


def oof_drops(tracks, inner=5):
    """Predicted drop 1 / drop 2 for each training track, from models that never saw it."""
    out = {}
    for fold in folds(tracks, inner, seed=2):
        test = set(fold)
        sub = train_slots([t for i, t in enumerate(tracks) if i not in test], (4, 8), soft=False)
        for i in fold:
            t = tracks[i]
            p = {1: t.phrases[0][0]}
            for slot in (4, 8):
                cands, feats = rows_for_test(t, slot, p)
                if cands:
                    p[slot] = cands[int(np.argmax(sub[slot].predict_proba(feats)[:, 1]))]
            out[t.id] = p
    return out


def train_slots(tracks, slots, soft=None):
    soft = SOFT_ANCHORS if soft is None else soft
    drops = oof_drops(tracks) if soft and any(s not in (4,) for s in slots) else {}
    models = {}
    for slot in slots:
        X, y = [], []
        for t in tracks:
            if slot not in t.cues:
                continue
            p = dict(t.cues)  # teacher forcing: anchors from the user's own cues
            p.pop(slot, None)
            if t.id in drops:
                for d in ((4,) if slot == 8 else (4, 8) if slot != 4 else ()):
                    if d in drops[t.id]:
                        p[d] = drops[t.id][d]
            cands, feats = rows_for(t, slot, p)
            X += feats
            y += [int(abs(b - t.cues[slot]) <= 1) for b in cands]
        models[slot] = HistGradientBoostingClassifier(max_iter=200, learning_rate=0.08,
                                                      max_leaf_nodes=15, random_state=0).fit(X, y)
    return models


PRESENCE = "always"  # threshold | always | model; "always" tested best (an extra build cue is one click to delete)


def presence_row(t, slot, p, best_prob, best_b):
    """Track-level row for 'is there a build cue?': best score + build/stem signals at the best spot."""
    anchor = p.get(4 if slot == 3 else 8)
    gap = ((anchor - best_b) / BAR) if anchor else 0.0
    return [best_prob, gap] + build_features(t, best_b) + ai_features(t, best_b)


def presence_models(tracks, inner=5):
    """Train presence classifiers on out-of-fold best scores, so the scores look like test-time ones."""
    full = [t for t in tracks if 4 in t.cues and 8 in t.cues]
    X = {s: [] for s in OPTIONAL}
    y = {s: [] for s in OPTIONAL}
    for fold in folds(full, inner, seed=1):
        test = set(fold)
        sub = train_slots([t for i, t in enumerate(full) if i not in test], OPTIONAL)
        for i in fold:
            t = full[i]
            for s in OPTIONAL:
                p = {k: v for k, v in t.cues.items() if k in (4, 8)}
                cands, feats = rows_for_test(t, s, p)
                if not cands:
                    continue
                prob = sub[s].predict_proba(feats)[:, 1]
                k = int(np.argmax(prob))
                X[s].append(presence_row(t, s, p, float(prob[k]), cands[k]))
                y[s].append(int(s in t.cues))
    return {s: HistGradientBoostingClassifier(max_iter=100, learning_rate=0.05, max_leaf_nodes=7,
                                              random_state=0).fit(X[s], y[s]) for s in OPTIONAL}


def rows_for_test(t, slot, p):
    anchor = anchor_of(slot, p)
    cands = [b for b in candidates(t, slot, p) if allowed(slot, b, p, t)]
    return cands, [features(t, b, anchor, slot) + sim_features(t, b, p, slot) + slot_extra(slot, p) for b in cands]


JOINT = False
BEAM_K = 5        # candidates kept per slot per beam
BEAM_WIDTH = 10   # layouts kept after each slot
PRIOR_W = 0.0     # weight of the learned spacing prior in joint decoding
PAIRS = [(3, 4), (2, 4), (2, 3), (7, 8), (6, 8), (6, 7), (4, 8), (8, 5)]


def spacing_prior(tracks):
    """Histogram of gaps (bars) between slot pairs in the user's cues, add-one smoothed."""
    prior = {}
    for a, c in PAIRS:
        gaps = Counter(round((t.cues[c] - t.cues[a]) / BAR) for t in tracks if a in t.cues and c in t.cues)
        n = sum(gaps.values())
        prior[(a, c)] = ({g: (v + 1) / (n + 200) for g, v in gaps.items()}, 1 / (n + 200))
    return prior


def prior_logp(models, p, slot):
    if not PRIOR_W or "prior" not in models:
        return 0.0
    total = 0.0
    for a, c in PAIRS:
        if slot in (a, c) and a in p and c in p:
            table, floor = models["prior"][(a, c)]
            total += np.log(table.get(round((p[c] - p[a]) / BAR), floor))
    return PRIOR_W * total


def predict_joint(t, models):
    beams = [(0.0, {1: t.phrases[0][0]})]
    for slot in ORDER:
        nxt = []
        for sc, p in beams:
            cands, feats = rows_for_test(t, slot, p)
            if not cands:
                nxt.append((sc, p))
                continue
            prob = models[slot].predict_proba(feats)[:, 1]
            norm = prob / max(prob.sum(), 1e-9)
            top = np.argsort(-prob)[:BEAM_K]
            if slot in OPTIONAL and "presence" not in models and prob[top[0]] < models["threshold"][slot]:
                nxt.append((sc, p))
                continue
            for k in top:
                q = dict(p)
                q[slot] = cands[k]
                nxt.append((sc + np.log(norm[k] + 1e-9) + prior_logp(models, q, slot), q))
        nxt.sort(key=lambda x: -x[0])
        beams = nxt[:BEAM_WIDTH]
    return beams[0][1]


DROP_TO_BREAKDOWN = 32  # beats: breakdown 2 comes at least this long after drop 1 (user's rule, 2026-11-13)
BREAKDOWN_MIN_GAP = 4  # beats; a breakdown this close to a drop is left out (user's rule, 2026-11-13)


def drop_close_breakdowns(p):
    for bd in (2, 6):
        if bd in p and any(d in p and abs(p[bd] - p[d]) <= BREAKDOWN_MIN_GAP for d in (4, 8)):
            del p[bd]
    return p


def predict(t, models, info=None):
    return drop_close_breakdowns(predict_joint(t, models) if JOINT else _predict_greedy(t, models, info))


def _predict_greedy(t, models, info=None):
    p = {1: t.phrases[0][0]}
    for slot in ORDER:
        cands, feats = rows_for_test(t, slot, p)
        if not cands:
            continue
        prob = models[slot].predict_proba(feats)[:, 1]
        k = int(np.argmax(prob))
        if slot == 8 and "drop2" in models:
            row = drop2_row(t, p[4], float(prob[k]), cands[k], len(cands))
            if models["drop2"].predict_proba([row])[0, 1] < DROP2_TH:
                continue  # single-drop track: no drop 2, so no breakdown 2 / build 2 either
        if slot in OPTIONAL:
            if "presence" in models:
                pm = models["presence"][slot]
                if pm.predict_proba([presence_row(t, slot, p, float(prob[k]), cands[k])])[0, 1] < 0.5:
                    continue
            elif prob[k] < models["threshold"][slot]:
                continue
        p[slot] = cands[k]
        if info is not None:
            truth = t.cues.get(slot)
            near = [j for j, b in enumerate(cands) if truth is not None and abs(b - truth) <= 1]
            info[slot] = (float(prob[k]), float(prob[near[0]]) if near else None)
    return p


# ---------- evaluation ----------

def folds(tracks, k, seed=0):
    idx = list(range(len(tracks)))
    random.Random(seed).shuffle(idx)
    return [idx[i::k] for i in range(k)]


def score(tracks, preds):
    rows = {s: Counter() for s in range(1, 9)}
    presence = Counter()
    perfect = full = 0
    for t, p in zip(tracks, preds):
        for s in range(1, 9):
            if s in p and s in t.cues:
                presence["edit"] += abs(p[s] - t.cues[s]) > 1
            elif s in p or s in t.cues:
                presence["edit"] += 1
        ok = True
        for s, truth in t.cues.items():
            d = abs(p[s] - truth) if s in p else None
            rows[s]["n"] += 1
            rows[s]["exact"] += d is not None and d <= 1
            rows[s]["bar"] += d is not None and d <= BAR
            rows[s]["4bars"] += d is not None and d <= 4 * BAR
            ok &= d is not None and d <= 1
        if 4 in t.cues and 8 in t.cues:
            full += 1
            for s in OPTIONAL:
                presence[("has build" if s in t.cues else "no build") + (" / predicted" if s in p else " / not predicted")] += 1
            perfect += ok and all((s in p) == (s in t.cues) for s in OPTIONAL)
    return rows, presence, perfect, full


SEED = 0


def cross_val(tracks, k):
    preds = [None] * len(tracks)
    for fold in folds(tracks, k, seed=SEED):
        test = set(fold)
        models = train([t for i, t in enumerate(tracks) if i not in test])
        for i in fold:
            preds[i] = predict(tracks[i], models)
    return preds


def report(tracks, k):
    preds = cross_val(tracks, k)
    rows, presence, perfect, full = score(tracks, preds)
    print(f"tracks {len(tracks)}, fully cued {full}, {k}-fold cross-validation\n")
    print(f"{'slot':<16}{'n':>5}{'exact':>9}{'1 bar':>9}{'4 bars':>9}")
    tot = Counter()
    for s in range(1, 9):
        r = rows[s]
        tot.update(r)
        n = r["n"] or 1
        print(f"{s} {NAMES[s]:<14}{r['n']:>5}" + "".join(f"{100 * r[x] / n:>8.0f}%" for x in ("exact", "bar", "4bars")))
    print(f"{'all cues':<16}{tot['n']:>5}" + "".join(f"{100 * tot[x] / tot['n']:>8.0f}%" for x in ("exact", "bar", "4bars")))
    print("\nbuild cue present?")
    for key, v in sorted(presence.items()):
        if key != "edit":
            print(f"  {key:<34}{v}")
    print(f"\nedits a user would make: {presence['edit']} ({presence['edit'] / len(tracks):.2f} per track)")
    print(f"\nfully cued tracks with every cue exact: {perfect}/{full}")


def diag(tracks):
    """How many user cues are reachable at all: a candidate within 1 beat, with true anchors."""
    print(f"{'slot':<16}{'cues':>6}{'no candidate':>14}")
    tot = Counter()
    for s in range(1, 9):
        n = miss = 0
        for t in tracks:
            if s not in t.cues or s == 1:
                continue
            p = dict(t.cues)
            p.pop(s)
            cands = [b for b in candidates(t, s, p) if allowed(s, b, p, t)]
            n += 1
            miss += not any(abs(b - t.cues[s]) <= 1 for b in cands)
        tot["n"] += n
        tot["miss"] += miss
        print(f"{s} {NAMES[s]:<14}{n:>6}{miss:>8} ({100 * miss / max(n, 1):.0f}%)")
    print(f"{'all':<16}{tot['n']:>6}{tot['miss']:>8} ({100 * tot['miss'] / tot['n']:.0f}%)")


def audit(tracks, k, out_path):
    """Cues where the model confidently disagrees with the user by 8+ bars, most confident first."""
    preds, infos = [None] * len(tracks), [None] * len(tracks)
    for fold in folds(tracks, k):
        test = set(fold)
        models = train([t for i, t in enumerate(tracks) if i not in test])
        for i in fold:
            infos[i] = {}
            preds[i] = predict(tracks[i], models, infos[i])
    rows = []
    for t, p, info in zip(tracks, preds, infos):
        for s, truth in t.cues.items():
            if s in p and s in info and abs(p[s] - truth) >= 8 * BAR and info[s][0] > 0.6:
                rows.append((info[s][0], info[s][1], t.name, s, truth, p[s]))
    rows.sort(key=lambda r: -r[0])
    with open(out_path, "w", encoding="utf-8") as f:
        nl = chr(10)
        f.write("Cues where the model disagrees with you by 8+ bars and is confident." + nl
                + "Check by ear: a real slip is worth fixing in rekordbox; if your cue is right, ignore it."
                + nl + nl)
        for conf, conf_user, name, s, truth, pb in rows:
            cu = f"{conf_user:.2f}" if conf_user is not None else "n/a"
            f.write(f"{name}{nl}    slot {s} {NAMES[s]}: yours at bar {(truth - 1) // 4 + 1}, "
                    f"model says bar {(pb - 1) // 4 + 1} (confidence {conf:.2f}, yours {cu}){nl}")
    print(f"{len(rows)} cues listed in {out_path}")


def curve(tracks, sizes=(10, 25, 50, 75, None), splits=4):
    print("training tracks -> exact accuracy on held-out tracks")
    for size in sizes:
        res = []
        for seed in range(splits):
            idx = list(range(len(tracks)))
            random.Random(seed).shuffle(idx)
            test, pool = idx[:20], idx[20:]
            tr = [tracks[i] for i in (pool if size is None else pool[:size])]
            models = train(tr)
            rows, *_ = score([tracks[i] for i in test], [predict(tracks[i], models) for i in test])
            n = sum(r["n"] for r in rows.values())
            res.append(sum(r["exact"] for r in rows.values()) / n)
        print(f"  {len(tr):>4}: {100 * np.mean(res):.0f}%  (range {100 * min(res):.0f}-{100 * max(res):.0f})")


if __name__ == "__main__":
    args = sys.argv[1:]
    db = args[args.index("--db") + 1] if "--db" in args else "../backups/warmup-57-hotcues.master.db"
    k = int(args[args.index("--folds") + 1]) if "--folds" in args else 10
    if args and args[0] == "train":
        # Train on every cued, AI-analysed track and save the model.
        import pickle
        from datetime import datetime
        USE_AI = True
        _, tracks = load_tracks(db)
        tracks = [t for t in tracks if ai_data(t)]
        # --unreviewed <pred.json> [--reviewed N]: leave out predicted tracks the user has not checked
        # yet (all but the first N of that playlist, in playlist order), so the model never learns
        # its own unchecked guesses.
        if "--unreviewed" in args:
            with open(args[args.index("--unreviewed") + 1], encoding="utf-8") as f:
                pred = json.load(f)
            n_ok = int(args[args.index("--reviewed") + 1]) if "--reviewed" in args else 0
            from pyrekordbox import MasterDatabase
            pl = [p for p in MasterDatabase(path=db).get_playlist().all() if p.Name == pred["playlist"]][0]
            order = [s.ContentID for s in sorted(pl.Songs, key=lambda s: s.TrackNo)]
            ok = set(order[:n_ok])
            skip = {t["ContentID"] for t in pred["tracks"]} - ok
            before = len(tracks)
            tracks = [t for t in tracks if t.id not in skip]
            print(f"left out {before - len(tracks)} unreviewed tracks from '{pred['playlist']}', kept {len(ok)} reviewed")
        models = train(tracks)
        os.makedirs(os.path.join(os.path.dirname(os.path.abspath(__file__)), "models"), exist_ok=True)
        out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "models",
                           f"hotcue-model-{datetime.now():%Y%m%d-%H%M}-{len(tracks)}tracks.pkl")
        with open(out, "wb") as f:
            pickle.dump({"models": models, "use_ai": True, "presence": PRESENCE, "build_rule": BUILD_RULE, "drop2": DROP2, "drop2_th": DROP2_TH, "no_ai_slots": sorted(NO_AI_SLOTS),
                         "ai_cands": AI_CANDS, "ai_cand_slots": sorted(AI_CAND_SLOTS),
                         "tracks": len(tracks), "created": datetime.now().isoformat(timespec="seconds")}, f)
        print(f"trained on {len(tracks)} tracks, saved {out}")
    elif args and args[0] in ("eval", "curve", "diag", "audit"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        _, tracks = load_tracks(db)
        if "--seed" in args:
            SEED = int(args[args.index("--seed") + 1])
        if "--drop2" in args:
            DROP2 = "model"
            if "--drop2-th" in args:
                DROP2_TH = float(args[args.index("--drop2-th") + 1])
            print(f"drop 2 presence model, threshold {DROP2_TH}")
        if "--sim" in args:
            USE_SIM = True
            if "--sim-slots" in args:
                SIM_REF = {k: v for k, v in SIM_REF.items()
                           if k in {int(x) for x in args[args.index("--sim-slots") + 1].split(",")}}
            print("section similarity features for slots", sorted(SIM_REF))
        if "--build-rule" in args:
            BUILD_RULE = True
            print("builds: only 16 or 32 beats before the drop")
        if "--no-ai-cands" in args:
            AI_CANDS = False
            print("AI section boundaries not used as candidates")
        if "--cands" in args:
            CANDS = args[args.index("--cands") + 1]
            print("candidates:", CANDS)
        if "--joint" in args:
            JOINT = True
            PRIOR_W = float(args[args.index("--prior") + 1]) if "--prior" in args else 0.0
            print(f"joint decoding, prior weight {PRIOR_W}")
        if "--soft-anchors" in args:
            SOFT_ANCHORS = True
            print("training on predicted drop anchors")
        if "--rb-extra" in args:
            USE_RB_EXTRA = True
            print("rekordbox 3-band waveform + vocal detection features on")
        if "--presence" in args:
            PRESENCE = args[args.index("--presence") + 1]
            print("build presence:", PRESENCE)
        if "--build" in args:
            USE_BUILD = True
            if "--build-slots" in args:
                BUILD_SLOTS = {int(x) for x in args[args.index("--build-slots") + 1].split(",")}
            print(f"build-up features on, slots: {sorted(BUILD_SLOTS) if BUILD_SLOTS else 'all'}")
        if "--ai" in args:
            USE_AI = True
            have = [t for t in tracks if ai_data(t)]
            print(f"AI features on: {len(have)}/{len(tracks)} tracks analysed; testing on those only")
            tracks = have
        elif "--ai-tracks" in args:
            tracks = [t for t in tracks if ai_data(t)]
            print(f"AI features off, same {len(tracks)} analysed tracks")
        if args[0] == "eval":
            report(tracks, k)
        elif args[0] == "curve":
            curve(tracks)
        elif args[0] == "diag":
            diag(tracks)
        else:
            from datetime import date
            os.makedirs(os.path.join(os.path.dirname(os.path.abspath(__file__)), "predictions"), exist_ok=True)
            audit(tracks, k, os.path.join(os.path.dirname(os.path.abspath(__file__)), "predictions",
                                          f"audit-{date.today():%Y%m%d}.txt"))
    else:
        print(__doc__)
