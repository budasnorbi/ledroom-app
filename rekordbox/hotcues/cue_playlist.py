"""Predict hot cues for a playlist, and later review how the user changed them.

Usage:
  python cue_playlist.py predict <master.db> <playlist> <out.json> [--model models/x.pkl]
      Predict hot cues for every track in the playlist with the newest saved model.
      Writes <out.json> in the same format as `hotcues.py snapshot`, so
      `hotcues.py restore <out.json>` can put the cues into rekordbox, plus a
      readable <out>.txt. Nothing is written to rekordbox by this command.
      The outro cue (pad E) is a 32-beat loop (16 near the track end). The start cue
      (pad A) is a 32/16/8-beat loop when pad B follows within 64 beats (see intro_loops.py).

  python cue_playlist.py review <master.db> <out.json>
      Compare the cues now in rekordbox with the predicted ones: per slot, how
      many were kept, moved (and by how much), deleted or added by hand.
      Read-only: pass a copy of master.db.
"""
import glob
import json
import os
import pickle
import sys
from collections import Counter
from datetime import datetime

import predict2 as P
from phrases import INTRO_SLOT, KIND_TO_SLOT, OUTRO_SLOT, load_tracks

HERE = os.path.dirname(os.path.abspath(__file__))
SLOT_TO_KIND = {s: k for k, s in KIND_TO_SLOT.items()}
LETTER = {1: "A", 2: "B", 3: "C", 4: "D", 5: "E", 6: "F", 7: "G", 8: "H"}


def newest_model():
    files = sorted(glob.glob(os.path.join(HERE, "models", "hotcue-model-*.pkl")), key=os.path.getmtime)
    if not files:
        sys.exit("no saved model, run: python predict2.py train --db <copy of master.db>")
    return files[-1]


def cue_record(slot, msec, loop=None):
    """A djmdCue row as JSON; `loop` (Track.loop_fields) makes it a saved loop."""
    return {"slot": LETTER[slot], "InMsec": msec, "InFrame": msec * 150 // 1000, "InMpegFrame": 0,
            "InMpegAbs": 0, "OutMsec": -1, "OutFrame": 0, "OutMpegFrame": 0, "OutMpegAbs": 0,
            "Kind": SLOT_TO_KIND[slot], "Color": -1, "ColorTableIndex": None, "ActiveLoop": None,
            "Comment": None, "BeatLoopSize": None, "CueMicrosec": None,
            "InPointSeekInfo": None, "OutPointSeekInfo": None, **(loop or {})}


def predict(db_path, playlist, out_path, model_path=None):
    model_path = model_path or newest_model()
    with open(model_path, "rb") as f:
        m = pickle.load(f)
    P.USE_AI = m["use_ai"]
    P.NO_AI_SLOTS = set(m["no_ai_slots"])
    # decoding settings the model was trained/tested with (older models: greedy, phrase candidates)
    P.CANDS = m.get("cands", "phrase")
    P.JOINT = m.get("joint", False)
    P.PRIOR_W = m.get("prior_w", 0.0)
    P.BUILD_RULE = m.get("build_rule", False)
    P.DROP2_TH = m.get("drop2_th", 0.5)  # the drop 2 model itself is in m["models"] when trained with it
    P.AI_CANDS = m.get("ai_cands", False)  # models from before 2026-11-15 were trained without them
    P.AI_CAND_SLOTS = set(m.get("ai_cand_slots", ()))
    _, tracks = load_tracks(db_path, only_cued=False, playlist=playlist)
    out, lines, no_ai = [], [], []
    for t in tracks:
        if any(q.Kind in KIND_TO_SLOT for q in t.content.Cues):
            print("skip, already has hot cues:", t.name)
            continue
        if P.USE_AI and not P.ai_data(t):
            no_ai.append(t.name)
        pred = P.predict(t, m["models"])
        lengths = {OUTRO_SLOT: None}  # None = outro default (32, 16 near the end)
        if INTRO_SLOT in pred and INTRO_SLOT + 1 in pred:
            n = t.intro_loop_beats(pred[INTRO_SLOT], pred[INTRO_SLOT + 1])
            if n:
                lengths[INTRO_SLOT] = n
        loops = {s: t.loop_fields(b, beats=lengths[s]) for s, b in pred.items() if s in lengths}
        cues = [cue_record(s, int(round(t.sec_of(b) * 1000)), loops.get(s)) for s, b in sorted(pred.items())]
        out.append({"ContentID": t.content.ID, "ContentUUID": t.content.UUID, "Title": t.content.Title,
                    "Artist": t.content.ArtistName, "FolderPath": t.content.FolderPath, "cues": cues,
                    "pred_beats": {str(s): b for s, b in pred.items()}})
        def loop_note(s, b):
            if not loops.get(s):
                return ""
            return f" loop {lengths[s] or t.loop_end_beat(b) - b}"

        bars = "  ".join(f"{s} {P.NAMES[s]} @bar {(b - 1) // 4 + 1}{loop_note(s, b)}"
                         for s, b in sorted(pred.items(), key=lambda x: x[1]))
        lines.append(f"{t.name}\n    bar: {bars}")
    data = {"created": datetime.now().isoformat(timespec="seconds"), "source": db_path,
            "playlist": playlist, "model": os.path.basename(model_path), "tracks": out}
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    with open(os.path.splitext(out_path)[0] + ".txt", "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    print(f"predicted {sum(len(t['cues']) for t in out)} hot cues for {len(out)} tracks -> {out_path}")
    if no_ai:
        print(f"WARNING: {len(no_ai)} tracks have no AI analysis, predictions for them are weaker:")
        for n in no_ai:
            print("   ", n)


def review(db_path, pred_path):
    with open(pred_path, encoding="utf-8") as f:
        data = json.load(f)
    _, tracks = load_tracks(db_path, only_cued=False, playlist=data["playlist"])
    by_id = {t.id: t for t in tracks}
    rows = {s: Counter() for s in range(1, 9)}
    moves = {s: Counter() for s in range(1, 9)}
    touched = untouched = 0
    changed_lines = []
    for rec in data["tracks"]:
        t = by_id.get(rec["ContentID"])
        if t is None:
            continue
        # Compare by time, mapped onto the track's current beatgrid: if the user re-analysed the
        # track (e.g. dynamic beatgrid), old beat numbers no longer line up.
        slot_of = {v: k for k, v in LETTER.items()}
        pred = {slot_of[c["slot"]]: t.beat_of(c["InMsec"] / 1000) for c in rec["cues"]}
        changes = []
        for s in range(1, 9):
            p, u = pred.get(s), t.cues.get(s)
            if p is None and u is None:
                continue
            if p is not None and u is None:
                rows[s]["deleted"] += 1
                changes.append(f"{s} deleted")
            elif p is None:
                rows[s]["added"] += 1
                changes.append(f"{s} added")
            elif abs(u - p) <= 1:
                rows[s]["kept"] += 1
            else:
                d = (u - p) / 4
                rows[s]["moved"] += 1
                moves[s][f"{d:+.0f}"] += 1
                changes.append(f"{s} moved {d:+.0f} bars")
        if changes:
            touched += 1
            changed_lines.append(f"  {t.name}: " + ", ".join(changes))
        else:
            untouched += 1
    print(f"playlist '{data['playlist']}', model {data['model']}")
    print(f"tracks left exactly as predicted: {untouched}, changed: {touched}\n")
    print(f"{'slot':16}{'kept':>6}{'moved':>7}{'deleted':>9}{'added':>7}   most common moves (bars)")
    tot = Counter()
    for s in range(1, 9):
        r = rows[s]
        tot.update(r)
        mv = ", ".join(f"{k}x{v}" for k, v in moves[s].most_common(4))
        print(f"{s} {P.NAMES[s]:14}{r['kept']:>6}{r['moved']:>7}{r['deleted']:>9}{r['added']:>7}   {mv}")
    n = tot["kept"] + tot["moved"] + tot["deleted"]
    print(f"{'all':16}{tot['kept']:>6}{tot['moved']:>7}{tot['deleted']:>9}{tot['added']:>7}")
    if n:
        print(f"\npredicted cues you kept: {tot['kept']}/{n} = {100 * tot['kept'] / n:.0f}%")
    print("\nchanges per track:")
    print("\n".join(changed_lines))


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    a = sys.argv[1:]
    if len(a) >= 4 and a[0] == "predict":
        predict(a[1], a[2], a[3], a[a.index("--model") + 1] if "--model" in a else None)
    elif len(a) == 3 and a[0] == "review":
        review(a[1], a[2])
    else:
        print(__doc__)
