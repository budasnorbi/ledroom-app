"""Snapshot and restore rekordbox hot cues.

Usage:
  python hotcues.py snapshot <master.db> <out.json>
      Export every hot cue (slots A-H) from a rekordbox master.db to JSON.
      Pass a copy of a backup, not the live DB, if rekordbox is running.

  python hotcues.py restore <in.json> [--db <master.db>] [--dry-run]
      Write the hot cues from the JSON back into master.db (default: the live
      rekordbox DB). Rekordbox must be closed. A timestamped backup of the DB
      is made first. Slots that already hold a hot cue are left untouched.
"""
import json
import logging
import os
import shutil
import subprocess
import sys
import warnings
from datetime import datetime
from uuid import uuid4

warnings.filterwarnings("ignore")
logging.disable(logging.WARNING)

from pyrekordbox import MasterDatabase  # noqa: E402
from pyrekordbox.masterdb import models  # noqa: E402

# rekordbox stores hot cue slots A-H as Kind 1,2,3,5,6,7,8,9 (0 = memory cue).
KIND_TO_SLOT = {1: "A", 2: "B", 3: "C", 5: "D", 6: "E", 7: "F", 8: "G", 9: "H"}
SLOT_TO_KIND = {v: k for k, v in KIND_TO_SLOT.items()}
CUE_FIELDS = [
    "InMsec", "InFrame", "InMpegFrame", "InMpegAbs", "OutMsec", "OutFrame",
    "OutMpegFrame", "OutMpegAbs", "Kind", "Color", "ColorTableIndex",
    "ActiveLoop", "Comment", "BeatLoopSize", "CueMicrosec",
    "InPointSeekInfo", "OutPointSeekInfo",
]


def open_db(path):
    if path:
        return MasterDatabase(path=path)
    return MasterDatabase()


def snapshot(db_path, out_path):
    db = open_db(db_path)
    tracks = []
    for c in db.get_content().all():
        cues = [q for q in c.Cues if q.Kind in KIND_TO_SLOT]
        if not cues:
            continue
        tracks.append({
            "ContentID": c.ID,
            "ContentUUID": c.UUID,
            "Title": c.Title,
            "Artist": c.ArtistName,
            "FolderPath": c.FolderPath,
            "cues": sorted(
                ({"slot": KIND_TO_SLOT[q.Kind], **{f: getattr(q, f) for f in CUE_FIELDS}} for q in cues),
                key=lambda x: x["slot"],
            ),
        })
    db.close()
    data = {"created": datetime.now().isoformat(timespec="seconds"), "source": db_path, "tracks": tracks}
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    print(f"saved {sum(len(t['cues']) for t in tracks)} hot cues from {len(tracks)} tracks to {out_path}")


def rekordbox_running():
    out = subprocess.run(["tasklist"], capture_output=True, text=True).stdout.lower()
    return "rekordbox.exe" in out


def plan_restore(db, data):
    """Return [(content, cue_dict)] for cues whose track exists and whose slot is free."""
    by_id = {c.ID: c for c in db.get_content().all()}
    by_path = {c.FolderPath: c for c in by_id.values()}
    todo, skipped = [], 0
    for t in data["tracks"]:
        c = by_id.get(t["ContentID"]) or by_path.get(t["FolderPath"])
        if c is None:
            print("track not found:", t["Artist"], "-", t["Title"])
            continue
        taken = {q.Kind for q in c.Cues}
        for cue in t["cues"]:
            if SLOT_TO_KIND[cue["slot"]] in taken:
                skipped += 1
            else:
                todo.append((c, cue))
    return todo, skipped


def restore(json_path, db_path=None, dry_run=False):
    if db_path is None and not dry_run and rekordbox_running():
        sys.exit("rekordbox is running - close it first")
    with open(json_path, encoding="utf-8") as f:
        data = json.load(f)
    live_path = db_path or os.path.join(os.environ["APPDATA"], "Pioneer", "rekordbox", "master.db")
    if not dry_run:
        backup = f"{live_path}.before-hotcue-restore.{datetime.now():%Y%m%d%H%M%S}"
        shutil.copy(live_path, backup)
        print("backup:", backup)
    db = open_db(db_path)
    todo, skipped = plan_restore(db, data)
    if not dry_run:
        for c, cue in todo:
            db.add(models.DjmdCue(
                ID=db.generate_unused_id(models.DjmdCue), UUID=str(uuid4()),
                ContentID=c.ID, ContentUUID=c.UUID, **{f: cue[f] for f in CUE_FIELDS},
            ))
        db.commit()
    db.close()
    print(f"{'would add' if dry_run else 'added'} {len(todo)} hot cues, skipped {skipped} (slot already taken)")


if __name__ == "__main__":
    args = sys.argv[1:]
    if len(args) == 3 and args[0] == "snapshot":
        snapshot(args[1], args[2])
    elif len(args) >= 2 and args[0] == "restore":
        db_path = args[args.index("--db") + 1] if "--db" in args else None
        restore(args[1], db_path, dry_run="--dry-run" in args)
    else:
        print(__doc__)
