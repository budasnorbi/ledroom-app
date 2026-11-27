"""Move hot cues that sit slightly off the beatgrid onto the nearest grid beat.

Cues drift off the grid when a track is re-analysed (for example with a dynamic
beatgrid) after its cues were set: the cue keeps its old time, the beats move.

Usage:
  python snap_cues.py <master.db> --dry-run    show what would change (use a copy)
  python snap_cues.py --write                  change the live rekordbox DB
      rekordbox must be closed; a timestamped backup is made first.

Only hot cues (slots A-H) are touched, never memory cues. A cue is moved only when
it is more than 2 ms and less than a quarter beat from a grid beat. Cues further off
(half a beat out, or before the first beat) are listed for checking by ear and left alone.
"""
import os
import shutil
import subprocess
import sys
from datetime import datetime

import numpy as np
from phrases import KIND_TO_SLOT, Track
from pyrekordbox import MasterDatabase

LIVE = os.path.join(os.environ["APPDATA"], "Pioneer", "rekordbox", "master.db")
MIN_MS = 2       # closer than this counts as on the grid (rekordbox stores whole milliseconds)
MAX_BEAT = 0.25  # snap only when within this fraction of a beat


def plan(db):
    """(moves, unsure, skipped): moves = [(name, row, slot, old ms, new ms)], unsure = [(name, slot, offset in beats)]."""
    moves, unsure, skipped = [], [], 0
    for c in db.get_content().all():
        rows = [q for q in c.Cues if q.Kind in KIND_TO_SLOT]
        if not rows:
            continue
        try:
            t = Track(c)
        except Exception:
            skipped += 1
            continue
        beat = float(np.median(np.diff(t.beat_times)))
        for q in rows:
            sec = q.InMsec / 1000
            i = int(np.argmin(np.abs(t.beat_times - sec)))
            off = sec - float(t.beat_times[i])
            if abs(off) * 1000 <= MIN_MS:
                continue
            if abs(off) < MAX_BEAT * beat:
                moves.append((t.name, q, KIND_TO_SLOT[q.Kind], q.InMsec, int(round(t.beat_times[i] * 1000))))
            else:
                unsure.append((t.name, KIND_TO_SLOT[q.Kind], off / beat))
    return moves, unsure, skipped


def main():
    args = sys.argv[1:]
    write = "--write" in args
    if write:
        if "rekordbox.exe" in subprocess.run(["tasklist"], capture_output=True, text=True).stdout.lower():
            sys.exit("rekordbox is running - close it first")
        backup = f"{LIVE}.before-snap-cues.{datetime.now():%Y%m%d%H%M%S}"
        shutil.copy(LIVE, backup)
        print("backup:", backup)
        db = MasterDatabase()
    else:
        paths = [a for a in args if not a.startswith("--")]
        if not paths:
            sys.exit(__doc__)
        db = MasterDatabase(path=paths[0])
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    moves, unsure, skipped = plan(db)
    last = None
    for name, row, slot, old, new in moves:
        if name != last:
            print(name)
            last = name
        print(f"    slot {slot}: {old} ms -> {new} ms ({new - old:+d} ms)")
        if write:
            row.InMsec = new
            row.InFrame = new * 150 // 1000
    if write:
        db.commit()
    db.close()
    print(f"\n{'moved' if write else 'would move'} {len(moves)} hot cues onto the grid "
          f"({len({m[0] for m in moves})} tracks); {skipped} tracks skipped (no analysis files)")
    if unsure:
        print(f"\nleft alone, more than a quarter beat off the grid ({len(unsure)}) - check these by ear:")
        for name, slot, off in unsure:
            print(f"    {name}  slot {slot}: {off:+.2f} beat")


if __name__ == "__main__":
    main()
