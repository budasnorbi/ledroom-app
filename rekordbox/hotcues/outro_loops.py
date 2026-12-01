"""Make every outro hot cue (pad E, slot 5: the mix-out point) a 32-beat loop.

Pressing pad E then holds the outro in a loop while the next track comes in.
The cue's start stays where it is; the loop is 32 beatgrid beats long, or 16
when 32 would run past the end of the grid. If 16 don't fit either, the cue stays
a plain hot cue. Cues that already are a loop (any length) are left alone.

Usage:
  python outro_loops.py <master.db> --dry-run      show what would change (use a copy)
  python outro_loops.py --write                    change the live rekordbox DB
      rekordbox must be closed; a timestamped backup is made first.
"""
import os
import shutil
import subprocess
import sys
from collections import Counter
from datetime import datetime

from phrases import KIND_TO_SLOT, OUTRO_SLOT, Track
from pyrekordbox import MasterDatabase

OUTRO_KIND = {s: k for k, s in KIND_TO_SLOT.items()}[OUTRO_SLOT]
LIVE = os.path.join(os.environ["APPDATA"], "Pioneer", "rekordbox", "master.db")


def plan(db):
    """[(track name, cue row, cue beat, loop fields)] plus counters for the rest."""
    todo, n = [], Counter()
    for c in db.get_content().all():
        rows = [q for q in c.Cues if q.Kind == OUTRO_KIND]
        if not rows:
            continue
        q = rows[0]
        if q.OutMsec is not None and q.OutMsec > q.InMsec:
            n["already a loop"] += 1
            continue
        try:
            t = Track(c)
        except Exception:
            n["skipped (no analysis files)"] += 1
            continue
        beat = t.beat_of(q.InMsec / 1000)
        fields = t.loop_fields(beat, q.InMsec)
        if not fields:
            n["too close to the end"] += 1
            continue
        todo.append((t.name, q, beat, fields, t.loop_end_beat(beat) - beat))
    return todo, n


def main():
    args = sys.argv[1:]
    write = "--write" in args
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if write:
        if "rekordbox.exe" in subprocess.run(["tasklist"], capture_output=True, text=True).stdout.lower():
            sys.exit("rekordbox is running - close it first")
        backup = f"{LIVE}.before-outro-loops.{datetime.now():%Y%m%d%H%M%S}"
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
        print(f"{name}\n    pad E at bar {(beat - 1) / 4 + 1:g}: loop {length} beats")
        if write:
            for f, v in fields.items():
                setattr(row, f, v)
    if write:
        db.commit()
    db.close()
    lengths = Counter(length for *_, length in todo)
    print(f"\n{'looped' if write else 'would loop'}: {lengths[32]} x 32 beats, {lengths[16]} x 16 beats; "
          + ", ".join(f"{v} {k}" for k, v in n.items()))


if __name__ == "__main__":
    main()
