"""Put an auto loop (rekordbox "Active Loop" memory cue) on every track's last hot cue.

The last hot cue is the mix-out point (usually pad E). A memory cue is added at the same
position, saved as a 32-beat loop (16 when 32 would run past the end of the beat grid) and
marked active (red in rekordbox), so the loop engages by itself when playback reaches it.
The hot cues stay.

How rekordbox 7 stores it (seen on a loop saved and toggled in rekordbox, 2026-12-01):
djmdCue Kind 4 = active memory loop, Kind 0 with OutMsec = plain memory loop (orange);
switching Active Loop only flips the Kind, the ActiveLoop column stays 0. BeatLoopSize is
the length as numerator << 16 | denominator (32 beats = 0x200001). The other values are
the ones rekordbox wrote on that row.

Usage:
  python active_loops.py <master.db> --dry-run [--playlist <name>]   show what would change (use a copy)
  python active_loops.py --write [--playlist <name>]                 change the live rekordbox DB
      rekordbox must be closed; a timestamped backup is made first.
  --pad5: only tracks with a pad 5 (E) hot cue, the loop on that cue instead of the last hot cue.

A track that already has a memory cue or plain memory loop at that position: it is made the
active loop. One that already has an active loop there is left alone.
"""
import os
import shutil
import subprocess
import sys
from collections import Counter
from datetime import datetime
from uuid import uuid4

from phrases import KIND_TO_SLOT, OUTRO_SLOT, Track
from pyrekordbox import MasterDatabase
from pyrekordbox.masterdb import models

LIVE = os.path.join(os.environ["APPDATA"], "Pioneer", "rekordbox", "master.db")
SAME_MS = 50  # a memory cue this close to the hot cue is the same position
MEMORY_CUE, ACTIVE_LOOP = 0, 4
# what rekordbox itself wrote on its active memory loop row
REKORDBOX_FIELDS = {"Color": 255, "ColorTableIndex": 0, "ActiveLoop": 0, "Comment": "", "CueMicrosec": 0}


def beat_loop_size(beats):
    """rekordbox's BeatLoopSize: the loop length as a fraction, numerator << 16 | denominator."""
    return beats << 16 | 1


def anchor_cue(hot, pad5):
    """Where the loop goes: the pad 5 (E) hot cue with --pad5 (None without one), else the last hot cue."""
    if pad5:
        return next((q for q in hot if KIND_TO_SLOT[q.Kind] == OUTRO_SLOT), None)
    return max(hot, key=lambda q: q.InMsec) if hot else None


def plan(db, playlist=None, pad5=False):
    if playlist:
        pl = next((p for p in db.get_playlist().all() if p.Name == playlist), None)
        if pl is None:
            sys.exit(f"no playlist named {playlist!r}")
        contents = [s.Content for s in pl.Songs]
    else:
        contents = db.get_content().all()
    todo, n = [], Counter()
    for c in contents:
        last = anchor_cue([q for q in c.Cues if q.Kind in KIND_TO_SLOT], pad5)
        if last is None:
            n["no pad 5 hot cue" if pad5 else "no hot cues"] += 1
            continue
        mem = next((q for q in c.Cues if q.Kind in (MEMORY_CUE, ACTIVE_LOOP)
                    and abs(q.InMsec - last.InMsec) <= SAME_MS), None)
        if mem is not None and mem.Kind == ACTIVE_LOOP:
            n["already an active loop there"] += 1
            continue
        try:
            t = Track(c)
        except Exception:
            n["skipped (no analysis files)"] += 1
            continue
        beat = t.beat_of(last.InMsec / 1000)
        loop = t.loop_fields(beat, last.InMsec)
        if not loop:
            n["too close to the end"] += 1
            continue
        length = t.loop_end_beat(beat) - beat
        fields = {**REKORDBOX_FIELDS, **loop, "Kind": ACTIVE_LOOP, "BeatLoopSize": beat_loop_size(length)}
        todo.append((t.name, c, last, mem, fields, beat, length))
    return todo, n


def add_cue(db, c, last, fields):
    db.add(models.DjmdCue(
        # djmdCue.ID is TEXT: an int here breaks the flush next to rekordbox's own (str) rows
        ID=str(db.generate_unused_id(models.DjmdCue)), UUID=str(uuid4()), ContentID=c.ID, ContentUUID=c.UUID,
        InMsec=last.InMsec, InFrame=last.InMsec * 150 // 1000, InMpegFrame=0, InMpegAbs=0,
        OutMpegFrame=0, OutMpegAbs=0, InPointSeekInfo=None, OutPointSeekInfo=None, **fields,
    ))


def main():
    args = sys.argv[1:]
    write = "--write" in args
    playlist = args[args.index("--playlist") + 1] if "--playlist" in args else None
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if write:
        if "rekordbox.exe" in subprocess.run(["tasklist"], capture_output=True, text=True).stdout.lower():
            sys.exit("rekordbox is running - close it first")
        db = MasterDatabase()
    else:
        paths = [a for i, a in enumerate(args) if not a.startswith("--") and (i == 0 or args[i - 1] != "--playlist")]
        if not paths:
            sys.exit(__doc__)
        db = MasterDatabase(path=paths[0])
    todo, n = plan(db, playlist, pad5="--pad5" in args)
    if write:
        backup = f"{LIVE}.before-active-loops.{datetime.now():%Y%m%d%H%M%S}"
        shutil.copy(LIVE, backup)
        print("backup:", backup)
    for name, c, last, mem, fields, beat, length in todo:
        print(f"{name}\n    bar {(beat - 1) / 4 + 1:g}: auto loop {length} beats"
              f"{' (existing memory cue made the active loop)' if mem else ''}")
        if write:
            if mem is not None:
                for f, v in fields.items():
                    setattr(mem, f, v)
            else:
                add_cue(db, c, last, fields)
    if write:
        db.commit()
    db.close()
    lengths = Counter(t[-1] for t in todo)
    print(f"\n{'added' if write else 'would add'}: {lengths[32]} x 32 beats, {lengths[16]} x 16 beats; "
          + ", ".join(f"{v} {k}" for k, v in n.items()))


if __name__ == "__main__":
    main()
