"""Predict hot cues from rekordbox phrase analysis, learned from hand-cued tracks.

Slot system (user's):
  1 start   2 breakdown 1   3 build 1   4 drop 1
  5 outro   6 breakdown 2   7 build 2   8 drop 2

Each slot has a few candidate rules. Training picks, per slot, the rule that hits
the user's cue most often (plus a build-presence threshold). Evaluation is
leave-one-out: every track is predicted with rules chosen from the other tracks.

Usage:
  python predict.py eval [--db ../backups/warmup-57-hotcues.master.db] [--misses]
"""
import sys
from collections import Counter

import numpy as np

from phrases import load_tracks

BAR = 4
TOL = {"exact (<=1 beat)": 1, "within 1 bar": BAR, "within 4 bars": 4 * BAR}


# ---------- phrase helpers ----------

def body(t):
    """Phrases without the trailing outro phrases."""
    ph = list(t.phrases)
    while len(ph) > 1 and ph[-1][1] == "outro":
        ph.pop()
    return ph


def chorus_blocks(t):
    """Start beats of chorus phrases that follow a non-chorus, non-intro phrase."""
    ph = t.phrases
    return [ph[i][0] for i in range(1, len(ph))
            if ph[i][1] == "chorus" and ph[i - 1][1] not in ("chorus", "intro")]


def run_before(t, beat):
    """Start beat of the run of non-chorus phrases that ends at `beat`."""
    ph = [p for p in t.phrases if p[0] < beat]
    start = beat
    for b, lab, _ in reversed(ph):
        if lab in ("chorus", "intro"):
            break
        start = b
    return start


def snap(t, beat, max_dist=BAR):
    starts = [p[0] for p in t.phrases]
    best = min(starts, key=lambda s: abs(s - beat))
    return best if abs(best - beat) <= max_dist else beat


def last_up_len(t, drop):
    """Length (bars) of the 'up' phrases directly before the drop."""
    n = 0
    for b, lab, ln in reversed([p for p in t.phrases if p[0] < drop]):
        if lab != "up":
            break
        n += ln
    return n / BAR


# ---------- candidate rules per slot ----------
# Each rule: f(track, predictions_so_far) -> beat or None

def drop_rules(nth):
    def blocks(t, p):
        bl = chorus_blocks(t)
        if nth == 2:
            bl = [b for b in bl if p.get(4) and b > p[4]]
            return bl[0] if bl else None
        return bl[0] if bl else next((x[0] for x in t.phrases if x[1] == "chorus"), None)

    def blocks_min_gap(t, p):
        # drop 2 = next chorus block after drop 1 that is at least 32 bars later
        bl = chorus_blocks(t)
        if nth == 1:
            return bl[0] if bl else None
        bl = [b for b in bl if p.get(4) and b >= p[4] + 32 * BAR]
        return bl[0] if bl else None

    def first_chorus(t, p):
        ch = [x[0] for x in t.phrases if x[1] == "chorus" and (nth == 1 or (p.get(4) and x[0] > p[4]))]
        return ch[0] if ch else None

    def after_break_of(bars):
        # first chorus preceded by a non-chorus run of at least `bars` bars
        def f(t, p):
            lo = p.get(4) if nth == 2 else None
            if nth == 2 and not lo:
                return None
            for b in chorus_blocks(t):
                if lo and b <= lo:
                    continue
                if b - run_before(t, b) >= bars * BAR:
                    return b
            return None
        return f

    def candidates(t, p, any_phrase):
        if any_phrase:
            c = [x[0] for x in t.phrases[1:] if x[1] != "outro"]
        else:
            c = [x[0] for x in t.phrases if x[1] == "chorus"]
        if nth == 2:
            if not p.get(4):
                return []
            c = [b for b in c if b >= p[4] + 16 * BAR]
        return c

    def first_jump(r, any_phrase):
        def f(t, p):
            return next((b for b in candidates(t, p, any_phrase) if t.jump(b) >= r), None)
        return f

    def max_jump(any_phrase, half):
        def f(t, p):
            c = candidates(t, p, any_phrase)
            if nth == 1 and half:
                c = [b for b in c if b < t.end_beat * 0.55]
            return max(c, key=t.jump) if c else None
        return f

    rules = {"chorus after break": blocks, "chorus after break, 32+ bars apart": blocks_min_gap,
             "first chorus": first_chorus}
    for n in (6, 8, 12, 16, 24):
        rules[f"chorus after a {n}+ bar break"] = after_break_of(n)
    for any_phrase in (False, True):
        where = "phrase" if any_phrase else "chorus"
        for r in (1.2, 1.3, 1.4, 1.5, 1.6, 1.8):
            rules[f"first {where} with energy x{r}"] = first_jump(r, any_phrase)
        rules[f"{where} with biggest energy jump"] = max_jump(any_phrase, False)
        rules[f"{where} with biggest energy jump, first 55%"] = max_jump(any_phrase, True)

    def break_and_jump(bars, r):
        def f(t, p):
            lo = p.get(4) if nth == 2 else None
            if nth == 2 and not lo:
                return None
            for b in chorus_blocks(t):
                if lo and b < lo + 16 * BAR:
                    continue
                if b - run_before(t, b) >= bars * BAR and t.jump(b) >= r:
                    return b
            return None
        return f

    for n in (4, 8, 12):
        for r in (1.2, 1.4, 1.6):
            rules[f"chorus after a {n}+ bar break with energy x{r}"] = break_and_jump(n, r)
    return rules


def breakdown_rules(drop_slot):
    def run_start(t, p):
        d = p.get(drop_slot)
        return run_before(t, d) if d else None

    def fixed(bars):
        def f(t, p):
            d = p.get(drop_slot)
            return snap(t, d - bars * BAR) if d else None
        return f

    def run_capped(bars):
        def f(t, p):
            d = p.get(drop_slot)
            if not d:
                return None
            return max(run_before(t, d), snap(t, d - bars * BAR))
        return f

    rules = {"start of break before drop": run_start}
    for n in (16, 24, 32):
        rules[f"drop - {n} bars"] = fixed(n)
        rules[f"start of break, max {n} bars"] = run_capped(n)
    return rules


def build_rules(drop_slot):
    def fixed(bars):
        def f(t, p):
            d = p.get(drop_slot)
            return d - bars * BAR if d else None
        return f

    def last_up(t, p):
        d = p.get(drop_slot)
        if not d:
            return None
        ups = [x[0] for x in t.phrases if x[0] < d and x[1] == "up"]
        return ups[-1] if ups and d - ups[-1] <= 16 * BAR else d - 8 * BAR

    return {"drop - 8 bars": fixed(8), "drop - 4 bars": fixed(4), "last up phrase": last_up}


def outro_rules():
    def last_body(t, p):
        return body(t)[-1][0]

    def outro_phrase(t, p):
        o = [x[0] for x in t.phrases if x[1] == "outro"]
        return o[0] if o else body(t)[-1][0]

    def after_drop2(bars):
        def f(t, p):
            d = p.get(8)
            return snap(t, d + bars * BAR) if d else None
        return f

    def first_break_after_drop2(t, p):
        d = p.get(8)
        if not d:
            return None
        nxt = [x for x in t.phrases if x[0] > d and x[1] != "chorus"]
        return nxt[0][0] if nxt else None

    return {"last phrase before outro": last_body, "outro phrase": outro_phrase,
            "drop 2 + 16 bars": after_drop2(16), "drop 2 + 32 bars": after_drop2(32),
            "first non-chorus after drop 2": first_break_after_drop2}


RULES = {1: {"first phrase": lambda t, p: t.phrases[0][0], "beat 1": lambda t, p: 1},
         4: drop_rules(1), 8: drop_rules(2),
         2: breakdown_rules(4), 6: breakdown_rules(8),
         3: build_rules(4), 7: build_rules(8),
         5: outro_rules()}
ORDER = [1, 4, 8, 2, 3, 6, 7, 5]  # dependency order
BUILD_OF = {3: 4, 7: 8}
THRESHOLDS = [0, 4, 6, 8, 12, 16]


# ---------- training / prediction ----------

def apply(t, model, truth_drops=False):
    p = {}
    for s in ORDER:
        if truth_drops and s in (4, 8) and s in t.cues:
            p[s] = t.cues[s]
            continue
        v = RULES[s][model["rule"][s]](t, p)
        if v is not None and s in BUILD_OF:
            d = p.get(BUILD_OF[s])
            if d is None or last_up_len(t, d) < model["build_min_up"]:
                v = None
        if v is not None:
            p[s] = int(v)
    return p


def fully_cued(t):
    return 4 in t.cues and 8 in t.cues


def train(tracks):
    model = {"rule": {s: next(iter(RULES[s])) for s in ORDER}, "build_min_up": 0}
    for s in ORDER:
        best, best_hits = None, -1
        for name in RULES[s]:
            model["rule"][s] = name
            hits = 0
            for t in tracks:
                if s not in t.cues:
                    continue
                v = apply(t, model, truth_drops=True).get(s) if s in BUILD_OF else apply(t, model).get(s)
                hits += v is not None and abs(v - t.cues[s]) <= 1
            if hits > best_hits:
                best, best_hits = name, hits
        model["rule"][s] = best
    # build presence threshold: how many bars of 'up' before the drop means "there is a build"
    best_acc = -1
    for th in THRESHOLDS:
        model["build_min_up"] = th
        acc = 0
        for t in filter(fully_cued, tracks):
            p = apply(t, model, truth_drops=True)
            acc += sum((s in p) == (s in t.cues) for s in BUILD_OF)
        if acc > best_acc:
            best_th, best_acc = th, acc
    model["build_min_up"] = best_th
    return model


def evaluate(tracks, show_misses=False):
    rows = {s: Counter() for s in range(1, 9)}
    presence = Counter()
    chosen = {s: Counter() for s in range(1, 9)}
    perfect = 0
    misses = []
    for i, t in enumerate(tracks):
        model = train(tracks[:i] + tracks[i + 1:])
        for s in range(1, 9):
            chosen[s][model["rule"][s]] += 1
        p = apply(t, model)
        all_ok = True
        for s, truth in t.cues.items():
            rows[s]["n"] += 1
            d = abs(p[s] - truth) if s in p else None
            for label, tol in TOL.items():
                rows[s][label] += d is not None and d <= tol
            if d is None or d > 1:
                all_ok = False
                misses.append((t.name, s, truth, p.get(s)))
        if fully_cued(t):
            for s in BUILD_OF:
                key = ("has build" if s in t.cues else "no build") + (" / predicted" if s in p else " / not predicted")
                presence[key] += 1
            perfect += all_ok and all((s in p) == (s in t.cues) for s in BUILD_OF)
    return rows, presence, chosen, perfect, misses


NAMES = {1: "start", 2: "breakdown 1", 3: "build 1", 4: "drop 1",
         5: "outro", 6: "breakdown 2", 7: "build 2", 8: "drop 2"}


def report(tracks, show_misses):
    rows, presence, chosen, perfect, misses = evaluate(tracks, show_misses)
    full = sum(map(fully_cued, tracks))
    print(f"tracks {len(tracks)}, fully cued {full}\n")
    print(f"{'slot':<16}{'n':>4}" + "".join(f"{k:>20}" for k in TOL) + "   rule chosen")
    tot = Counter()
    for s in range(1, 9):
        r = rows[s]
        n = r["n"] or 1
        tot.update(r)
        print(f"{s} {NAMES[s]:<14}{r['n']:>4}" + "".join(f"{100 * r[k] / n:>19.0f}%" for k in TOL)
              + "   " + chosen[s].most_common(1)[0][0])
    print(f"{'all cues':<16}{tot['n']:>4}" + "".join(f"{100 * tot[k] / tot['n']:>19.0f}%" for k in TOL))
    print("\nbuild cue present? (fully cued tracks, both builds)")
    for k, v in sorted(presence.items()):
        print(f"  {k:<36}{v}")
    print(f"\nfully cued tracks with every cue exact: {perfect}/{full}")
    if show_misses:
        print("\nmisses (track, slot, your beat, predicted beat; 4 beats = 1 bar)")
        for name, s, truth, pred in misses:
            off = "missing" if pred is None else f"{(pred - truth) / BAR:+.1f} bars"
            print(f"  {s} {NAMES[s]:<12} {off:>12}  {name[:60]}")


if __name__ == "__main__":
    args = sys.argv[1:]
    db = args[args.index("--db") + 1] if "--db" in args else "../backups/warmup-57-hotcues.master.db"
    if args and args[0] == "eval":
        _, tracks = load_tracks(db)
        report(tracks, "--misses" in args)
    else:
        print(__doc__)
