"""Move build hot cues (slots 3 and 7) to exactly 32 beats before their drop (slots 4 and 8).

This makes every build cue a fixed-length lead-in, so a drop switch (jump from one
track's build into another track's drop) always lands on time.

Usage:
  python switch_cues.py <master.db> --dry-run      show what would change (use a copy)
  python switch_cues.py --write                    change the live rekordbox DB
      rekordbox must be closed; a timestamped backup is made first.

If 32 beats before the drop would land on or before the breakdown cue (slot 2 / 6),
16 beats is used instead; if that is also not after the breakdown, the cue is left alone.
Only existing build cues are moved. Tracks where you left a build slot empty stay
as they are. The new position is the beatgrid beat 32 beats before the drop beat.
"""
import os
import shutil
import subprocess
import sys
from datetime import datetime

from phrases import KIND_TO_SLOT, Track
from pyrekordbox import MasterDatabase

LEAD = 32  # beats before the drop
PAIRS = {3: 4, 7: 8}  # build slot -> its drop slot
BREAKDOWN = {3: 2, 7: 6}  # build slot -> the breakdown it must stay after
SLOT_TO_KIND = {s: k for k, s in KIND_TO_SLOT.items()}
LIVE = os.path.join(os.environ["APPDATA"], "Pioneer", "rekordbox", "master.db")


def plan(db):
    """[(track name, cue row, build slot, old beat, new beat, new msec)] for builds not yet at drop-32."""
    todo, same, skipped, kept = [], 0, 0, 0
    for c in db.get_content().all():
        if not any(q.Kind in KIND_TO_SLOT for q in c.Cues):
            continue
        try:
            t = Track(c)
        except Exception:
            skipped += 1
            continue
        rows = {KIND_TO_SLOT[q.Kind]: q for q in c.Cues if q.Kind in KIND_TO_SLOT}
        for build, drop in PAIRS.items():
            if build not in t.cues or drop not in t.cues:
                continue
            # 32 beats before the drop; if that falls on/before the breakdown, try 16; else leave it
            bd = t.cues.get(BREAKDOWN[build], 0)
            target = next((t.cues[drop] - lead for lead in (LEAD, 16) if t.cues[drop] - lead > bd), None)
            if target is None or target < 1:
                kept += 1
                continue
            if t.cues[build] == target:
                same += 1
                continue
            todo.append((t.name, rows[build], build, t.cues[build], target, int(round(t.sec_of(target) * 1000))))
    return todo, same, skipped, kept


def main():
    args = sys.argv[1:]
    write = "--write" in args
    if write:
        if "rekordbox.exe" in subprocess.run(["tasklist"], capture_output=True, text=True).stdout.lower():
            sys.exit("rekordbox is running - close it first")
        backup = f"{LIVE}.before-switch-cues.{datetime.now():%Y%m%d%H%M%S}"
        shutil.copy(LIVE, backup)
        print("backup:", backup)
        db = MasterDatabase()
    else:
        paths = [a for a in args if not a.startswith("--")]
        if not paths:
            sys.exit(__doc__)
        db = MasterDatabase(path=paths[0])
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    todo, same, skipped, kept = plan(db)
    for name, row, build, old, new, msec in todo:
        print(f"{name}\n    slot {build}: bar {(old - 1) / 4 + 1:g} -> bar {(new - 1) / 4 + 1:g} "
              f"({(new - old) / 4:+g} bars, {'later' if new > old else 'earlier'})")
        if write:
            row.InMsec = msec
            row.InFrame = msec * 150 // 1000
    if write:
        db.commit()
    db.close()
    print(f"\n{'moved' if write else 'would move'} {len(todo)} build cues; {same} already at {LEAD} beats; "
          f"{kept} left as they are (breakdown too close to the drop); "
          f"{skipped} tracks skipped (no analysis files)")


if __name__ == "__main__":
    main()
