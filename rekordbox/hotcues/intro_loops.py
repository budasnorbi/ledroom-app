"""Make the start hot cue (pad A, slot 1: the mix-in point) a loop when the intro is short.

When pad B follows pad A within 64 beats, pad A becomes a saved loop of 32 beats, or
16 / 8 when 32 would run past pad B, so pressing pad A holds the intro for a long blend.
No loop when the intro has more vocals than the track's average (a looped vocal sounds
stuck), has no kick, or when not even 8 beats fit. Cues that already are a loop are left
alone, except a 32/16/8-beat loop the rules now reject (made by an earlier run): that one
goes back to a plain hot cue.

Usage:
  python intro_loops.py <master.db> --dry-run      show what would change (use a copy)
  python intro_loops.py --write                    change the live rekordbox DB
      rekordbox must be closed; a timestamped backup is made first.
"""
import os
import shutil
import subprocess
import sys
from collections import Counter
from datetime import datetime

from phrases import INTRO_LOOP_BEATS, INTRO_MAX_GAP, INTRO_SLOT, KIND_TO_SLOT, Track
from pyrekordbox import MasterDatabase

SLOT_TO_KIND = {s: k for k, s in KIND_TO_SLOT.items()}
NO_LOOP = {"OutMsec": -1, "OutFrame": 0}  # what rekordbox stores on a plain hot cue
LIVE = os.path.join(os.environ["APPDATA"], "Pioneer", "rekordbox", "master.db")


def plan(db):
    """[(track name, cue row, cue beat, loop fields, loop length)] plus counters for the rest."""
    todo, n = [], Counter()
    for c in db.get_content().all():
        a = next((q for q in c.Cues if q.Kind == SLOT_TO_KIND[INTRO_SLOT]), None)
        b = next((q for q in c.Cues if q.Kind == SLOT_TO_KIND[INTRO_SLOT + 1]), None)
        if a is None or b is None:
            continue
        try:
            t = Track(c)
        except Exception:
            n["skipped (no analysis files)"] += 1
            continue
        beat_a, beat_b = t.beat_of(a.InMsec / 1000), t.beat_of(b.InMsec / 1000)
        if not 0 < beat_b - beat_a < INTRO_MAX_GAP:
            continue
        length = t.intro_loop_beats(beat_a, beat_b)
        if a.OutMsec is not None and a.OutMsec > a.InMsec:
            # a loop of one of our lengths that the rules now reject was made by this script: undo it
            if length is None and t.beat_of(a.OutMsec / 1000) - beat_a in INTRO_LOOP_BEATS:
                todo.append((t.name, a, beat_a, NO_LOOP, 0))
            else:
                n["already a loop"] += 1
            continue
        if length is None:
            n["skipped (vocals, no kick or under 8 beats)"] += 1
            continue
        todo.append((t.name, a, beat_a, t.loop_fields(beat_a, a.InMsec, length), length))
    return todo, n


def main():
    args = sys.argv[1:]
    write = "--write" in args
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if write:
        if "rekordbox.exe" in subprocess.run(["tasklist"], capture_output=True, text=True).stdout.lower():
            sys.exit("rekordbox is running - close it first")
        backup = f"{LIVE}.before-intro-loops.{datetime.now():%Y%m%d%H%M%S}"
        shutil.copy(LIVE, backup)
        print("backup:", backup)
        db = MasterDatabase()
    else:
        paths = [a for a in args if not a.startswith("--")]
        if not paths:
            sys.exit(__doc__)
        db = MasterDatabase(path=paths[0])
    todo, n = plan(db)
    for name, row, beat, fields, length in todo:
        what = f"loop {length} beats" if length else "remove loop (fails the rules now)"
        print(f"{name}\n    pad A at bar {(beat - 1) / 4 + 1:g}: {what}")
        if write:
            for f, v in fields.items():
                setattr(row, f, v)
    if write:
        db.commit()
    db.close()
    lengths = Counter(length for *_, length in todo if length)
    removed = sum(1 for *_, length in todo if not length)
    print(f"\n{'looped' if write else 'would loop'}: "
          + (", ".join(f"{lengths[k]} x {k} beats" for k in sorted(lengths, reverse=True)) or "nothing")
          + (f"; {'removed' if write else 'would remove'} {removed} loops" if removed else "")
          + "".join(f"; {v} {k}" for k, v in n.items()))


if __name__ == "__main__":
    main()
