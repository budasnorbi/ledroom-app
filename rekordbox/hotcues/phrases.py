"""Shared loading of tracks, beatgrids, phrases and hot cues."""
import logging
import os
import warnings

warnings.filterwarnings("ignore")
logging.disable(logging.WARNING)

import numpy as np  # noqa: E402
from pyrekordbox import MasterDatabase  # noqa: E402
from pyrekordbox.anlz import AnlzFile  # noqa: E402

KIND_TO_SLOT = {1: 1, 2: 2, 3: 3, 5: 4, 6: 5, 7: 6, 8: 7, 9: 8}

# The outro hot cue (slot 5 = pad E, the mix-out point) is saved as a loop: 32 beats,
# or 16 when 32 would run past the end of the beat grid; shorter = plain hot cue.
OUTRO_SLOT = 5
LOOP_BEATS = (32, 16)
# The start hot cue (slot 1 = pad A, the mix-in point) is saved as a loop when the next
# cue follows within 64 beats: the longest of these lengths that stays before that cue.
INTRO_SLOT = 1
INTRO_MAX_GAP = 64
INTRO_LOOP_BEATS = (32, 16, 8)
VOCAL_FPS = 44100 / 2048  # rekordbox vocal detection (PVDI) values per second
# A loop needs a kick: no kick = low band (PWV7) under 0.4 of the track average and no
# on-beat low pulse (40 ms after the beat vs. the half-beat, under 1.2x). Tuned 2026-12-09
# on the 77 intro loops: the no-kick intros sat at 0.08-0.34 low, pulse 0.79-0.94.
KICK_LOW_MIN = 0.4
KICK_PULSE_MIN = 1.2
SHARE = os.path.join(os.environ["APPDATA"], "Pioneer", "rekordbox", "share")

# Normalised phrase labels. PSSI kind meaning depends on the track mood.
HIGH = {1: "intro", 2: "up", 3: "down", 5: "chorus", 6: "outro"}
MID = {1: "intro", 2: "verse", 3: "verse", 4: "verse", 5: "verse", 6: "verse", 7: "verse",
       8: "bridge", 9: "chorus", 10: "outro"}
LOW = {1: "intro", 2: "verse", 3: "verse", 4: "verse", 5: "verse", 6: "verse", 7: "verse",
       8: "bridge", 9: "chorus", 10: "outro"}
MOODS = {1: HIGH, 2: MID, 3: LOW}


class Track:
    def __init__(self, content):
        self.content = content
        self.id = content.ID
        self.name = f"{content.ArtistName} - {content.Title}"
        base = SHARE + content.AnalysisDataPath[:-3]
        grid = AnlzFile.parse_file(base + "DAT").get_tag("PQTZ").get()
        times = np.asarray(grid[2] if len(grid) > 2 else grid[1], dtype=float)
        self.beat_times = times / 1000 if times.max() > 10000 else times  # seconds, index 0 = beat 1
        ext = AnlzFile.parse_file(base + "EXT")
        heights, colors = ext.get_tag("PWV5").get()
        self.wave = np.asarray(heights, dtype=float)  # 150 values per second
        self.bands = np.asarray(colors, dtype=float)  # 3 colour channels; channel 0 tracks the bass
        # rekordbox 3-band waveform (PWV7: low, mid, high per byte, 150/s) and vocal confidence (PVDI)
        self.bands3 = None
        self.vocal = None
        try:
            ex2 = AnlzFile.parse_file(base + "2EX")
            pw = ex2.get_tag("PWV7").content
            self.bands3 = np.frombuffer(pw.entries, np.uint8).reshape(-1, 3).astype(float)
            self.vocal = np.frombuffer(ex2.get_tag("PVDI").content.confidence, np.uint8).astype(float)
        except Exception:
            pass
        pssi = ext.get_tag("PSSI").content
        labels = MOODS.get(pssi.mood, HIGH)
        self.mood = pssi.mood
        self.end_beat = int(pssi.end_beat)
        ents = list(pssi.entries)
        self.phrases = []  # (start_beat, label, length_beats)
        for i, e in enumerate(ents):
            nxt = ents[i + 1].beat if i + 1 < len(ents) else self.end_beat
            self.phrases.append((int(e.beat), labels.get(e.kind, f"k{e.kind}"), int(nxt - e.beat)))
        self.cues = {}  # slot -> beat number (1-based)
        for q in content.Cues:
            if q.Kind in KIND_TO_SLOT:
                self.cues[KIND_TO_SLOT[q.Kind]] = self.beat_of(q.InMsec / 1000)

    def beat_of(self, sec):
        return int(np.argmin(np.abs(self.beat_times - sec))) + 1

    def sec_of(self, beat):
        b = min(max(beat, 1), len(self.beat_times))
        return float(self.beat_times[b - 1])

    def loop_end_beat(self, beat):
        """End beat of the outro loop starting at `beat`: 32 beats on, 16 near the track end, else None."""
        return next((beat + n for n in LOOP_BEATS if beat + n <= len(self.beat_times)), None)

    def intro_loop_beats(self, a, b):
        """Loop length for the start cue at beat `a` when the next cue is at beat `b`, or None.

        None when b is 64+ beats on, no length fits before b, the loop has more vocals
        than the track's average (a looped vocal sounds stuck) or has no kick."""
        if not 0 < b - a < INTRO_MAX_GAP:
            return None
        n = next((n for n in INTRO_LOOP_BEATS if n <= b - a and a + n <= len(self.beat_times)), None)
        if n is None:
            return None
        if self.vocal is not None and len(self.vocal):
            seg = self.vocal[int(self.sec_of(a) * VOCAL_FPS):int(self.sec_of(a + n) * VOCAL_FPS)]
            if len(seg) and seg.mean() > max(self.vocal.mean(), 1e-6):
                return None
        return n if self.has_kick(a, n) else None

    def has_kick(self, a, n):
        """Whether the `n` beats from beat `a` carry a kick (True when PWV7 is missing)."""
        if self.bands3 is None or not len(self.bands3):
            return True
        low = self.bands3[:, 0]
        loop = low[int(self.sec_of(a) * 150):int(self.sec_of(a + n) * 150)]
        if len(loop) and loop.mean() >= KICK_LOW_MIN * max(low.mean(), 1e-6):
            return True
        on, off = [], []
        for b in range(a, a + n):
            s0, s1 = self.sec_of(b), self.sec_of(b + 1)
            i, m = int(s0 * 150), int((s0 + s1) / 2 * 150)
            on.append(low[i:i + 6].mean() if i < len(low) else 0.0)
            off.append(low[m:m + 6].mean() if m < len(low) else 0.0)
        return float(np.mean(on)) >= KICK_PULSE_MIN * max(float(np.mean(off)), 1e-6)

    def loop_fields(self, beat, in_msec=None, beats=None):
        """djmdCue fields that make the hot cue at `beat` a saved loop ({} when no loop fits).

        The loop is the grid's length of those beats (`beats`, default: the outro length),
        from the cue's own start `in_msec` (default: the beat itself), so a cue slightly off
        the grid still loops whole beats."""
        end = beat + beats if beats else self.loop_end_beat(beat)
        if end is None:
            return {}
        start = self.sec_of(beat) * 1000 if in_msec is None else in_msec
        ms = int(round(start + (self.sec_of(end) - self.sec_of(beat)) * 1000))
        return {"OutMsec": ms, "OutFrame": ms * 150 // 1000}

    def energy(self, b0, b1):
        """Mean waveform height between two beats."""
        i0, i1 = int(self.sec_of(b0) * 150), int(self.sec_of(b1) * 150)
        seg = self.wave[max(i0, 0):max(i1, i0 + 1)]
        return float(seg.mean()) if len(seg) else 0.0

    def band_energy(self, b0, b1):
        """Mean of each colour channel between two beats (array of 3)."""
        i0, i1 = int(self.sec_of(b0) * 150), int(self.sec_of(b1) * 150)
        seg = self.bands[max(i0, 0):max(i1, i0 + 1)]
        return seg.mean(axis=0) if len(seg) else np.zeros(3)

    def jump(self, beat, bars=8):
        """Energy ratio of the `bars` after a beat versus the `bars` before it."""
        before = self.energy(beat - bars * 4, beat)
        return self.energy(beat, beat + bars * 4) / max(before, 1e-6)

    def phrase_string(self):
        inv = {b: s for s, b in self.cues.items()}
        out = []
        for b, lab, ln in self.phrases:
            mark = "".join(f"[{s}]" for s, cb in self.cues.items() if abs(cb - b) <= 1)
            out.append(f"{lab}{ln // 4}{mark}")
        off = [f"[{s}@{(cb - 1) / 4:.0f}]" for s, cb in self.cues.items()
               if not any(abs(cb - p[0]) <= 1 for p in self.phrases)]
        return " ".join(out) + ("  off:" + "".join(off) if off else "")


def load_tracks(db_path, only_cued=True, playlist=None):
    db = MasterDatabase(path=db_path)
    if playlist:
        pl = [p for p in db.get_playlist().all() if p.Name == playlist][0]
        contents = [s.Content for s in pl.Songs]
    else:
        contents = db.get_content().all()
    tracks = []
    for c in contents:
        if only_cued and not any(q.Kind in KIND_TO_SLOT for q in c.Cues):
            continue
        try:
            tracks.append(Track(c))
        except Exception as e:  # missing analysis files
            print("skip", c.Title, e)
    return db, tracks
