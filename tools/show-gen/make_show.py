"""LED show generator v2: cuts the show on rekordbox's phrases and fill-ins, and
uses Demucs stems, 3-band energy and 16th-note hits for accents.

Usage: make_show.py song.json deep.json catalog.json device_id out.json
                    [used.json profiles.json library.json]
       make_show.py --selfcheck
Writes the regions plus a `reasons` list (why each region looks as it does), so
the DJ's corrections can be checked against the reasoning, and `doubts`: places where the
analyses disagree. used.json (db.ts `used`) makes every song's show unique: each role takes
the effect of its pool the fewest other songs use, among those that suit the job:
profiles.json (light.ts) says how much light each effect gives and whether it moves."""
import json
import math
import os
import re
import sys
import uuid
import zlib
from bisect import bisect_left, bisect_right

# never: the DJ finds strobes disturbing (Flash, Gate, Blink and Theater looks strobe too);
# rainbows ignore the song's colors (the DJ is happy with the colors)
NO_GO = ("Strobe", "Flash", "Gate", "Stutter", "Blackout", "Negative", "Lightning", "Blink", "Theater",
         "Rainbow", "Colorloop")
# the catalog's motion variants of one effect look alike: told apart from other effects by this
VARIANT = re.compile(r" (In|Out|Fade|Swell|Mix|Duo|Spread|Hue)\b")


def fx_family(name):
    return VARIANT.sub("", name)


def pearson(x, y):
    """Correlation of two equal-length series, None when either does not vary."""
    mx, my = sum(x) / len(x), sum(y) / len(y)
    sxy = sum((p - mx) * (q - my) for p, q in zip(x, y))
    sxx, syy = sum((p - mx) ** 2 for p in x), sum((q - my) ** 2 for q in y)
    return sxy / math.sqrt(sxx * syy) if sxx > 1e-9 and syy > 1e-9 else None


def choose(pool, used, taken, seed, taste={}, recent={}, beside=()):
    """The best of ranked(...)."""
    order = ranked(pool, used, taken, seed, taste, recent, beside=beside)
    return order[0] if order else None


# a look the DJ likes ranks as if this many fewer songs used it. With 6 the same few came back in every
# third song (Spotlight, Drift, Counter Waves); every song its own goes first
PICK = float(os.environ.get("SHOW_GEN_PICK", 2))
# how much more a song counts that plays the look in the same kind of part: by songs alone the looks only
# builds use were always the rarest, and every third build had one of the same three
JOB = float(os.environ.get("SHOW_GEN_JOB", 5))


def liked_in(picks):
    """What the DJ picked in Versions for one kind of part: effect or "~family" -> picked +1, passed over for
    another -1/3, never under 0. What they refused does not count: Waves, refused for one song's kick pulse,
    was the pick in the next (2026-12-29: with refusals the picks of other songs told nothing)."""
    score = {}
    for p in picks:
        if p["picked"] in ("none", "more"):
            continue
        for o in p["offers"]:
            for name in o["effect"].split(" + "):
                for k in (name, "~" + fx_family(name)):
                    score[k] = score.get(k, 0) + (1 if o["key"] == p["picked"] else -1 / 3)
    return {k: v for k, v in score.items() if v > 0}


def picked_in(picks):
    """The effects the DJ picked, one at a time or two at once."""
    return {n for p in picks for o in p["offers"] if o["key"] == p["picked"] for n in o["effect"].split(" + ")}


def liking(score, name):
    """Whether the DJ likes `name`, or another variant of it, in this kind of part."""
    return name in score or "~" + fx_family(name) in score


def ranked(pool, used, taken, seed, taste={}, recent={}, played={}, beside=()):
    """The pool's effects, best first: the one whose family (its variants look alike) the fewest of the last
    generated songs use (`recent`: a playlist's batch), then the fewest other songs (the DJ's
    taste counts for or against it like as many songs), not yet taken in this show if one is
    left, a family not yet in it first; the song's seed rotates the pool, so equals differ
    from song to song. `played`: how many songs have it with the very sliders it would get here;
    `beside`: the effects of the song before, which come last."""
    pool = [n for n in pool if not any(w in n for w in NO_GO)]
    if not pool:
        return []
    k = seed % len(pool)
    order = pool[k:] + pool[:k]
    free = [n for n in order if n not in taken] or order
    fams = {fx_family(n) for n in taken}
    free = [n for n in free if fx_family(n) not in fams] or free
    near = {}
    for n, w in recent.items():
        near[fx_family(n)] = near.get(fx_family(n), 0) + w
    # Songs further back only weigh in: with sliders of its own an effect is another look in another song, and
    # sorted by them first, what the DJ likes never counted. sorted keeps the first of equals
    next_to = {fx_family(n) for n in beside}

    def cost(n):
        w = near.get(fx_family(n), 0)
        return fx_family(n) in next_to, played.get(n, 0), used.get(n, 0) - taste.get(n, 0) + 3 * w
    return sorted(free, key=cost)


# On and off this often a beat at most, or a look reads as a strobe (3 a second, at 120 BPM): 31
# copies swinging over the strip blink every LED 4 to 6 times a beat, though light and movement
# look fine (Bars Sway Out Hue, 30 % of a simulated batch's beat looks). The DJ's own stay under 1
MAX_BLINKS = 1.5
ALIVE = 0.3  # least movement or beat dip (share of the light, per cycle) of a look that is not static


ONE_JOB = ("tuned", "open")  # light.ts VARIANTS that are no setting to choose
NEAR = 0.65  # an effect that gets this close to its role's light still suits: variety counts too


def setting(variants, target):
    """The mildest slider setting (light.ts VARIANTS, mildest first) of an effect that reaches
    `target` light at full brightness and still moves or pulses, else its brightest one that
    comes near; None when none does."""
    alive = {n: p["light"] for n, p in variants.items()
             if n not in ONE_JOB and max(p["motion"], p["depth"]) >= ALIVE}
    reach = [n for n in alive if alive[n] >= target]
    if reach:
        return reach[0]
    best = max(alive, key=alive.get, default=None)
    return best if best and alive[best] >= target * NEAR else None


def scaled(values, light, target):
    """Brightness values (0-255) in the same proportions, so that a look giving `light` at
    full brightness averages `target`."""
    k = 255 * target / light / (sum(values) / len(values))
    return [min(255, round(v * k)) for v in values]


def simplify(pts, tol):
    """The fewest of the (t, v) points whose straight lines stay within `tol` of all of them."""
    keep, spans = {0, len(pts) - 1}, [(0, len(pts) - 1)]
    while spans:
        a, b = spans.pop()
        (t0, v0), (t1, v1) = pts[a], pts[b]
        off = [abs(v0 + (v1 - v0) * (t - t0) / (t1 - t0) - v) for t, v in pts[a + 1:b]]
        if off and max(off) > tol:
            m = a + 1 + off.index(max(off))
            keep.add(m)
            spans += [(a, m), (m, b)]
    return [pts[i] for i in sorted(keep)]


def cut(keys, dt):
    """Keyframes from `dt` ms on: a curve whose region starts that much later."""
    after = [k for k in keys if k["t"] > dt]
    before = [k for k in keys if k["t"] <= dt]
    if not before or not after:
        return [dict((before or after)[-1 if before else 0], t=0)]
    p, q = before[-1], after[0]
    u = (dt - p["t"]) / (q["t"] - p["t"])
    v = p["v"]
    if not isinstance(v, list):
        v = round(v + (q["v"] - v) * u, 3)
    elif u:
        v = [round(x + (y - x) * u) for x, y in zip(v, q["v"])]
    return [dict(p, t=0, v=v)] + [dict(k, t=round(k["t"] - dt, 3)) for k in after]


def until(keys, dt, steps=False):
    """Keyframes up to `dt` ms: a curve whose region ends there. `steps`: it holds each value to the next."""
    before = [k for k in keys if k["t"] < dt]
    end = before[-1] if steps and before else cut(keys, dt)[0]
    return before + [dict(end, t=round(dt, 3), bend=0)]


def on_bars(phrases, bar):
    """`phrases` moved onto the bars where rekordbox cut the whole song a beat early (17 of
    the DJ's 81: every phrase on beat 4, the music changing on the 1 after it). An upbeat
    before the first bar is left dark. `bar` = each beat's number in its bar."""
    at = lambda beat: bar[beat - 1] if 0 < beat <= len(bar) else None
    starts = {at(p["beat"]) for p in phrases[1:]}
    if starts == {4}:
        move = lambda beat: beat + 1 if beat else beat
        phrases = [dict(p, beat=move(p["beat"]) if i else p["beat"], endBeat=move(p["endBeat"]),
                        fillBeat=move(p["fillBeat"])) for i, p in enumerate(phrases)]
    elif starts - {1}:
        return phrases  # no single fault: the grid itself may be off
    first = phrases[0]["beat"]
    down = next((b for b in range(first, first + 4) if at(b) == 1), first)
    return [dict(phrases[0], beat=down)] + phrases[1:]


def slips(starts, change):
    """How many beats after each phrase start (0-based beats) the music's own start is: 0, a beat
    or two where the grid slipped (228382043 from bar 39), one or two bars where rekordbox
    counted a bar wrong (157526586: every phrase from bar 49 on 2 bars early). `change(x)` = how
    much what plays changes at beat x. The same slip holds until the changes clearly speak for
    another: one early fill moves nothing."""
    moves = (0, -1, 1, -2, 2, -4, 4, -8, 8)
    cost = lambda m, q: 0 if m == q else 0.25 if abs(m - q) < 4 else 0.4
    best = {0: (0, [])}
    for x in starts:
        step = {}
        for m in moves:
            q = max(best, key=lambda q: best[q][0] - cost(m, q))
            step[m] = (best[q][0] - cost(m, q) + change(x + m) - 0.05 * (m != 0), best[q][1] + [m])
        best = step
    return max(best.values(), key=lambda way: way[0])[1]


def mean(xs, a, b):
    seg = xs[a:b]
    return sum(seg) / len(seg) if seg else 0.0


# how full drums and bass are in a drop; song_limits() lowers them for a song that never gets there
DROP_DRUMS, DROP_BASS = 0.88, 0.85


def drop_like(kick, drums, bass, a, b):
    """Kick and bass both in over beats a to b: what makes a drop. Loud drums without kicks (a
    roll) are none. Not softer than this: at 0.82 and 0.8 the build the DJ corrected in
    236069467 (bars 9-16) reads as a drop again."""
    return sum(kick[a:b]) * 2 >= b - a and mean(drums, a, b) > DROP_DRUMS and mean(bass, a, b) > DROP_BASS


def song_limits(kick, drums, bass, choruses):
    """The limits for a song that got no drop at all (89 of 1049): a little under its own fullest 4
    bars of Chorus with a kick. The floors keep "kick and bass together": a Chorus without a bass
    stays none."""
    full = [(mean(drums, x, x + 16), mean(bass, x, x + 16)) for a, b in choruses for x in range(a, b - 15, 4)
            if sum(any(kick[y:y + 4]) for y in range(x, x + 16, 4)) >= 3]
    full = [(d, w) for d, w in full if d >= 0.7 and w >= 0.5]
    if not full:
        return DROP_DRUMS, DROP_BASS
    d, w = max(full, key=sum)
    return min(DROP_DRUMS, d - 0.05), min(DROP_BASS, w - 0.05)


def drop_start(kick, drums, bass, change, a, first):
    """Where the drop found at beat `first` of a Chorus from beat a starts: a bar earlier when the kick
    and the music's change came there, the bass only a little under the limit (57479993 bar 123: 0.84,
    the drop a bar late). One bar only: four made the DJ's build in 236069467 (bars 9-16) a drop."""
    x = first - 4
    if x >= a and sum(kick[x:first]) >= 3 and mean(drums, x, first) > DROP_DRUMS and mean(bass, x, first) > 0.6 \
            and change(x) >= 0.2 and change(x) > 1.5 * change(first):
        return x
    return first


def drop_starts(kick, drums, bass, x):
    """A drop can start at beat x: its first bar is drop-like, or has the kick and its first 4
    bars are together. One weaker first bar made drops start late or go missing: at the hot cues
    of the DJ's 750 songs (669 with drums and bass estimated from the full mix) this finds 80 %
    of the drops instead of 74 %, and takes 3.4 % of the breaks and builds for one, not 3.2 %."""
    return drop_like(kick, drums, bass, x, x + 4) or (
        sum(kick[x:x + 4]) >= 2 and drop_like(kick, drums, bass, x, x + 16))


def jumps_in(kick, drums, bass, x):
    """Kick, drums and bass all come in at beat x at once, the bass a little too quiet for a drop's limit
    (83039025 bars 33 and 97: the drop's look came two bars late). 45 of 1,050 songs get
    more drop by it; 19 of the 36 drops it starts carry a cue of the DJ's, like 47 % of the other drops."""
    up = lambda xs: mean(xs, x, x + 4) - mean(xs, x - 4, x) >= 0.4
    return (x >= 4 and sum(kick[x:x + 4]) >= 3 and sum(kick[x - 4:x]) <= 1 and mean(drums, x, x + 4) > DROP_DRUMS
            and mean(bass, x, x + 4) >= 0.6 and up(drums) and up(bass))


def keep(on, n):
    """On or off per bar, a run under n bars (a breath, a stray hit) taken as what was before it."""
    out, i = list(on), 0
    while i < len(out):
        j = i
        while j < len(out) and out[j] == out[i]:
            j += 1
        if i and j < len(out) and j - i < n:
            out[i:j] = [out[i - 1]] * (j - i)
            while i and out[i - 1] == out[i]:
                i -= 1
        else:
            i = j
    return out


def best_cuts(worth, longest):
    """The bars to cut at (0 always one), parts of 2 to `longest` bars: worth[i] is what a cut at bar i
    is worth. Every cut costs, a part under 4 bars and an odd one a little more."""
    n = len(worth)
    best = [(0.0, 0)] + [(-math.inf, 0)] * n
    for j in range(1, n + 1):
        for i in range(max(0, j - longest), j - 1 if n > 1 else j):
            bars = j - i
            score = best[i][0] + (worth[i] - 0.75 if i else 0) - 0.35 * (bars < 4) - 0.1 * (bars % 2)
            if score > best[j][0]:
                best[j] = (score, i)
    cuts, j = [], n
    while j:
        j = best[j][1]
        cuts.append(j)
    return cuts[::-1]


SAME = 0.9  # likeness from which two parts are the same; under it, from AKIN, the same with something on top
# by kind, over what parts of two different songs reach by chance (240 songs, 2026-12-29): 1 % of the drops and
# builds, 2 % of the breaks; 5 % of the rest, where 1 % would take 0.95 and lose the real ones
AKIN = {"chorus": 0.82, "up": 0.77, "down": 0.85, "groove": 0.8}


def twins(kinds, likeness):
    """For each part the earlier one it sounds like, as (its index, how much), or None. Compared with the first
    of each sound. Builds, drops and breaks are only like their own kind, intro, grooves and outro like one
    another; a stop between drops is like nothing."""
    pool = lambda k: k if k in ("up", "chorus", "down") else "groove"
    firsts, out = [], []
    for i, k in enumerate(kinds):
        near = max(((likeness(j, i), -j) for j in firsts if pool(kinds[j]) == pool(k)), default=(0, 0))
        out.append((-near[1], near[0]) if near[0] >= AKIN[pool(k)] and k != "dip" else None)
        if out[-1] is None and k != "dip":
            firsts.append(i)
    return out


if sys.argv[1:] == ["--selfcheck"]:
    like = {(0, 3): 0.95, (1, 2): 0.8, (0, 1): 0.99, (0, 4): 0.79}
    assert twins(["intro", "up", "up", "outro", "outro"], lambda j, i: like.get((j, i), 0)) \
        == [None, None, (1, 0.8), (0, 0.95), None]
    assert twins(["chorus", "dip", "chorus"], lambda j, i: 1) == [None, None, (0, 1)]
    assert keep([1, 1, 0, 1, 1], 2) == [1] * 5 and keep([1, 1, 0, 0, 1, 1], 2) == [1, 1, 0, 0, 1, 1]
    assert keep([1, 1, 0, 1, 0, 0], 2) == [1, 1, 1, 1, 0, 0]
    assert best_cuts([0] * 8, 16) == [0] and best_cuts([0], 16) == [0]
    assert best_cuts([0] * 15 + [2] + [0] * 3 + [2] + [0] * 8, 16) == [0, 15, 19]  # 142671348 bars 33-60
    assert len(best_cuts([0] * 32, 16)) == 2  # never one look for long
    assert best_cuts([0, 9, 0, 0], 16) == [0]  # no part of one bar
    line = [dict(t=0, v=0, bend=0), dict(t=100, v=100, bend=0)]
    assert [(k["t"], k["v"]) for k in cut(line, 25)] == [(0, 25), (75, 100)]
    assert [(k["t"], k["v"]) for k in cut(line, 200)] == [(0, 100)]
    ph = lambda *b: [dict(beat=x, endBeat=y, fillBeat=None) for x, y in zip(b, b[1:])]
    four = [1, 2, 3, 4] * 20
    assert [p["beat"] for p in on_bars(ph(1, 32, 64, 79), four)] == [1, 33, 65]  # a beat early
    assert on_bars(ph(1, 33, 65, 79), four) == ph(1, 33, 65, 79)
    assert on_bars(ph(1, 31, 63, 79), four) == ph(1, 31, 63, 79)  # not understood: as it is
    assert on_bars(ph(1, 35, 79), [3, 4] + four)[0]["beat"] == 3  # an upbeat
    assert on_bars(ph(1, 79), [3, 4] + four)[0]["beat"] == 3  # also in a song of one phrase
    jumps = lambda *at: lambda x: float(x in at)
    assert slips([32, 64, 96], jumps(32, 64, 96)) == [0, 0, 0]
    assert slips([32, 64, 96, 128], jumps(32, 65, 97, 129)) == [0, 1, 1, 1]  # slips on the way
    assert slips([32, 64, 96], lambda x: {60: 0.6, 64: 0.4}.get(x, x in (32, 96))) == [0, 0, 0]  # a fill
    dim, full = dict(light=0.1, motion=1, depth=1), dict(light=0.6, motion=1, depth=0)
    assert setting({"stock": dim, "copies": full}, 0.05) == "stock"
    assert setting({"stock": dim, "copies": full}, 0.4) == "copies"
    assert setting({"stock": dim, "copies": full}, 0.8) == "copies"  # near enough
    assert setting({"stock": dim}, 0.4) is None  # can never be bright enough
    assert setting({"stock": dict(light=1, motion=0, depth=0)}, 0.4) is None  # a still picture
    assert scaled([100, 200], 0.5, 0.25) == [85, 170]
    assert scaled([255], 0.1, 0.4) == [255]
    p = ["Fest A", "Fest B Strobe", "Fest C", "Fest D Flash", "Fest E"]
    assert choose(p, {"Fest A": 3, "Fest C": 1, "Fest E": 2}, set(), 0) == "Fest C"
    assert choose(p, {"Fest A": 3, "Fest C": 1}, set(), 0) == "Fest E"  # unused one first
    assert choose(p, {}, {"Fest A"}, 0) == "Fest C"
    assert choose(["Fest A"], {}, {"Fest A"}, 0) == "Fest A"  # pool used up: reuse
    assert choose(["Fest A", "Fest C"], {}, set(), 1) == "Fest C"  # the seed rotates equals
    rise = [dict(t=0, v=0, bend=0), dict(t=100, v=200, bend=0)]
    assert [(k["t"], k["v"]) for k in until(rise, 50)] == [(0, 0), (50, 100)]
    assert [(k["t"], k["v"]) for k in until(rise, 50, True)] == [(0, 0), (50, 0)]
    assert [(k["t"], k["v"]) for k in until(rise, 150)] == [(0, 0), (100, 200), (150, 200)]
    assert all(not any(w in choose(p, {}, set(), s) for w in NO_GO) for s in range(9))
    assert choose(["Fest A", "Fest C"], {}, set(), 0, {"Fest A": -1}) == "Fest C"  # the DJ removed A
    assert choose(["Fest Strobe"], {}, set(), 0) is None
    # fit scoring's measure: light on every kick fits, light between them does not
    kick = [1, 0, 0, 0] * 4
    assert pearson([1, 0.2, 0.1, 0.1] * 4, kick) > 0.9
    assert pearson([0.1, 0.1, 1, 0.1] * 4, kick) < 0
    assert pearson([0.5] * 16, kick) is None
    # a batch: the song before used the library's rarest effect, so the next one takes another
    assert choose(["Fest A", "Fest C"], {"Fest A": 1, "Fest C": 9}, set(), 0, beside=["Fest A"]) == "Fest C"
    # a variant of an effect the song before used counts as that effect
    assert choose(["Fest Bars Sway In", "Fest Dots Orbit"], {"Fest Dots Orbit": 5}, set(), 0, {},
                  beside=["Fest Bars Sway Out Hue"]) == "Fest Dots Orbit"
    assert choose(["Fest Bars Sway In", "Fest Dots Orbit"], {}, {"Fest Bars Sway Out"}, 0) == "Fest Dots Orbit"
    assert choose(["Beat Theater", "Beat Rainbow"], {}, set(), 0) is None
    picks = [dict(kind="Drop", picked="a", offers=[dict(key="a", effect="Fest Waves Fade"), dict(key="b", effect="Fest Fire")]),
             dict(kind="Drop", picked="more", offers=[dict(key="c", effect="Fest Laser + Fest Noise")])]
    liked = liked_in(picks)
    assert [liking(liked, n) for n in ("Fest Waves Fade", "Fest Waves Swell", "Fest Fire", "Fest Laser")] \
        == [True, True, False, False]
    assert picked_in(picks) == {"Fest Waves Fade"}
    ramp = [(0, 0), (1, 0), (2, 0), (3, 1), (4, 1), (5, 1.05), (6, 1)]
    assert simplify(ramp, 0.1) == [(0, 0), (2, 0), (3, 1), (6, 1)]
    kicks, loud = [1.0] * 32, [0.98] * 32
    soft_bar = [0.8] * 4 + [0.95] * 28  # the bass comes in a little soft, then full
    assert not drop_like(kicks, loud, soft_bar, 0, 4) and drop_starts(kicks, loud, soft_bar, 0)
    assert not drop_starts(kicks, loud, [0.81] * 32, 0)  # the DJ's build in 236069467
    assert not drop_starts([0.0] * 4 + kicks[4:], loud, loud, 0)  # no kick yet: a bar later
    assert drop_starts([0.0] * 4 + kicks[4:], loud, loud, 4)
    comes = lambda level, before=0.1: [before] * 4 + [level] * 28
    assert jumps_in(comes(1, 0), comes(0.94), comes(0.74), 4)
    assert not jumps_in(comes(1, 0), comes(0.94), comes(0.82, 0.8), 4)  # the bass played before: 236069467
    assert song_limits(kicks, loud, [0.8] * 32, [(0, 32)])[1] < 0.8
    assert song_limits(kicks, loud, [0.1] * 32, [(0, 32)]) == (0.88, 0.85)  # no bass, no drop
    assert song_limits([0.0] * 32, loud, [0.8] * 32, [(0, 32)]) == (0.88, 0.85)  # no kick either
    late = [0.8] * 4 + [0.9] * 28
    assert drop_start(kicks, loud, late, lambda x: {0: 0.6, 4: 0.05}[x], 0, 4) == 0
    assert drop_start(kicks, loud, late, lambda x: {0: 0.1, 4: 0.3}[x], 0, 4) == 4  # the music changes later
    assert drop_start(kicks, loud, [0.8] * 32, lambda x: {0: 0.6, 12: 0.05}.get(x, 0), 0, 16) == 16  # 236069467
    print("selfcheck ok")
    sys.exit(0)


def fail(reason):
    sys.exit(f"Error: {reason}")  # how LEDroom finds the reason in a run's output


def broken(song, deep):
    """What the analysis lacks or has only a part of, [] when it is whole. Unchecked, a stem cut
    short gave a show of another song's shape, and a missing one a traceback."""
    n = len(song["beats"])
    out = []

    def check(name, values, length):
        try:
            if len(values) != length or not all(math.isfinite(v) for v in values):
                out.append(name)
        except TypeError:  # not there, or holes in it
            out.append(name)
    facts = deep.get("facts") or {}
    for k in ("low", "mid", "high"):
        check(f"{k} band", (deep.get("bands") or {}).get(k), n)
    for k in ("vocals", "drums", "bass", "other"):
        check(f"{k} stem", (deep.get("stems") or {}).get(k), n)
    for k in ("kick", "hat", "bass", "lead"):
        check(f"{k} hits", (facts.get("hits") or {}).get(k), 4 * n)
    if len(facts.get("melody") or []) != n:
        out.append("melody")
    for k in ("voice", "sound"):
        curve = facts.get(k) or {"stepMs": 0, "level": []}
        level = curve["level"]
        whole = len(level) * curve["stepMs"] >= 0.9 * song["beats"][-1]["ms"]  # the audio may end before the grid
        check(f"{k} curve", level, len(level) if level and whole else -1)
    return out + [k for k in ("stemDb", "energy", "gridOffsetMs") if facts.get(k) is None] \
        + ["sections (allin1)"] * (not deep.get("allin1"))


SONG = json.load(open(sys.argv[1]))
DEEP = json.load(open(sys.argv[2]))
CATALOG = json.load(open(sys.argv[3]))
if not SONG["beats"] or not (SONG.get("phrases") or {}).get("phrases"):
    fail("the song has no beats or no phrases: analyse it in rekordbox with Phrase on")
if faults := broken(SONG, DEEP):
    fail(f"the analysis has no usable {', '.join(faults)}: analyse the song again (run.mjs without --reuse)")
# argv[4], the strip, is unused: regions play on the whole scene
OUT = sys.argv[5]
USED = json.load(open(sys.argv[6])) if len(sys.argv) > 6 else {}
TASTE, USED_COLORS, RECENT = USED.get("taste", {}), USED.get("palettes", {}), USED.get("recent", {})
OPENED = USED.get("intros", {})  # effect -> how many other songs open with it
INTROS = {}  # the same by effect family
for _name, _songs in OPENED.items():
    INTROS[fx_family(_name)] = INTROS.get(fx_family(_name), 0) + _songs
BY_KIND = {}  # kind of part ("Drop") -> the DJ's picks in Versions, of every song
for _picks in USED.get("picks", {}).values():
    for _pick in _picks:
        BY_KIND.setdefault(_pick["kind"], []).append(_pick)
LIKED = {k: liked_in(p) for k, p in BY_KIND.items()}
PICKED = {k: picked_in(p) for k, p in BY_KIND.items()}
USED_SETTINGS = USED.get("settings", {})  # "effect|ix c1 c2 c3" -> how many other songs play it so
JOBS = USED.get("jobs", {})  # "Build|effect" -> how many other songs play it in that kind of part
DJ_PARTS = USED.get("parts")  # the arrangement as the DJ approved it: [{startMs, endMs, label}]
USED = USED.get("effects", {})
LIBRARY = json.load(open(sys.argv[8])) if len(sys.argv) > 8 else {}
PROFILES = json.load(open(sys.argv[7])) if len(sys.argv) > 7 else {}
SEED = zlib.crc32(str(SONG["id"]).encode())

FX = CATALOG["effects"]
BEAT = [b["ms"] for b in SONG["beats"]]
N = len(BEAT)
END_MS = SONG["decodedS"] * 1000
GAPS = {i for i, g in enumerate(SONG["structure"]["gap"]) if g}
LOW, MID, HIGH = (DEEP["bands"][k] for k in ("low", "mid", "high"))
VOX, BASS, DRUMS, OTHER = (DEEP["stems"][k] for k in ("vocals", "bass", "drums", "other"))
CUES = sorted(c["InMsec"] for c in SONG.get("cues") or [] if c["Kind"] > 0)
FACTS = DEEP["facts"]  # music_facts.py
if FACTS["stemDb"]["vocals"] < -25:  # only what leaks in from the other stems: nobody sings
    VOX = [0.0] * N
# the same for drums and bass: measured against their own loudest part, bleed reads as playing
if FACTS["stemDb"].get("drums", 0) < -25:
    DRUMS = [0.0] * N
    FACTS["hits"].update({k: [0.0] * (4 * N) for k in ("kick", "snare", "hat")})
    FACTS["gridOffsetMs"] = 0
if FACTS["stemDb"].get("bass", 0) < -25:
    BASS = [0.0] * N
    FACTS["hits"]["bass"] = [0.0] * (4 * N)
# per beat: the kick lands on it, a hat between it and the next
KICK = [float(FACTS["hits"]["kick"][4 * i] > 0.4) for i in range(N)]
# where rekordbox's grid runs beside a steady kick the kick still plays: 260325100's second drop (32
# bars, half a beat off) was a groove, 45819389's first (bars 9-16, a 16th off) a build
beside = [[FACTS["hits"]["kick"][4 * i + j] > 0.4 for i in range(N)] for j in (1, 2, 3)]
off_grid = [x for x in range(N - 7) if sum(KICK[x:x + 8]) <= 2 and any(sum(k[x:x + 8]) >= 7 for k in beside)]
for x in off_grid:
    KICK[x:x + 8] = [1.0] * 8
HALF_TIME = set()
KICKED = list(KICK)  # as it plays: under a half-time beat KICK counts as steady


def half_time(a, b, bass, voice):
    """Half time (dubstep, trap): kick about once a bar under full drums and bass is a drop too (the DJ,
    2026-12-27). Four bars of it, so that no single kick makes one."""
    for x in range(a, b - 15):
        if KICKED[x] and sum(KICKED[x:x + 16]) < 8 and sum(any(KICKED[y:y + 4]) for y in range(x, x + 16, 4)) >= 3 \
                and mean(DRUMS, x, x + 16) > DROP_DRUMS and mean(BASS, x, x + 16) > bass and mean(VOX, x, x + 16) < voice:
            HALF_TIME.update(range(x, x + 16))
            KICK[x:x + 16] = [1.0] * 16


def slow(a, b):
    """Beats a to b are mostly half time: the light moves at half speed there (the DJ, 2026-12-28)."""
    return sum(i in HALF_TIME for i in range(a, b)) * 2 > b - a


half_time(0, N, 0.85, 0.5)
HAT = [float(FACTS["hits"]["hat"][4 * i + 2] > 0.4) for i in range(N)]


# Colors: main and accent. The family by how energetic the song is among the DJ's analysed
# songs (more energy, redder; calmer, bluer), as rekordbox calls nearly every song's mood
# "high". Within the family the pair the fewest other songs use. No red with green.
PALETTES = [
    [([0, 90, 255], [150, 0, 255]), ([0, 200, 255], [70, 0, 255]), ([80, 0, 255], [255, 60, 170]),
     ([0, 60, 255], [0, 230, 255])],  # calm: blues and violets
    [([255, 0, 110], [0, 140, 255]), ([170, 0, 255], [0, 210, 255]), ([255, 60, 170], [110, 0, 255]),
     ([150, 0, 255], [255, 110, 0])],  # mid: magentas and violets
    [([255, 0, 40], [170, 0, 255]), ([255, 40, 0], [255, 170, 0]), ([255, 0, 90], [255, 120, 0]),
     ([255, 0, 40], [0, 100, 255])],  # high: reds
]
MOOD = SONG["phrases"].get("mood") or "mid"


def energy_rank(own, library):
    """Where the song stands among the library's (measure -> its songs' values, sorted), 0 (calmest) to 1,
    over all measures; equals count half."""
    ranks = []
    for k, v in own.items():
        others = library.get(k)
        ranks.append((bisect_left(others, v) + bisect_right(others, v)) / 2 / len(others) if others else 0.5)
    return sum(ranks) / len(ranks)


# the ranks' means crowd around the middle: ranked once more, a third of the songs per family
SONGS = list(LIBRARY.values())
MEASURES = {k: sorted(song[k] for song in SONGS if k in song) for k in {k for song in SONGS for k in song}}
MEANS = [energy_rank(song, MEASURES) for song in SONGS]
OWN = energy_rank(FACTS["energy"], MEASURES)
ENERGY = sum(m < OWN for m in MEANS) / len(MEANS) if len(MEANS) >= 10 else 0.5
level = min(2, int(ENERGY * 3))
if MOOD == "low":
    level = max(0, level - 1)
family = PALETTES[level]
first = SEED % len(family)
M, A = min(family[first:] + family[:first],
           key=lambda pair: USED_COLORS.get(json.dumps(pair, separators=(",", ":")), 0))
W, K = [255, 255, 255], [0, 0, 0]


def beat_ms(i):  # i: 0-based beat; the song's end past the last beat
    # a first beat just before the audio starts (encoder delay) counts from its start
    return max(0, BEAT[i]) if i < N else END_MS


def kf(t, v, bend=0):
    return {"t": round(t, 3), "v": v, "bend": bend}


def effect(name, col, period=None, **params):
    if name == "Solid":
        e = dict(fx=0, sx=128, ix=128, c1=128, c2=128, c3=16)
    else:
        e = dict(fx=FX.index(name), sx=200, ix=128, c1=128, c2=128, c3=16, clock=True)
        parts = CATALOG["fxdata"][e["fx"]].split(";")
        if len(parts) > 4:
            for kv in parts[4].split(","):
                k, _, v = kv.partition("=")
                if k in ("sx", "ix", "c1", "c2", "c3", "pal"):
                    e[k] = int(v)
    e.update(fxName=name, o1=False, o2=False, o3=False, pal=e.get("pal", 0),
             col=[col[0], col[1] if len(col) > 1 else K, col[2] if len(col) > 2 else K])
    if period is not None:
        e["period"] = period
    e.update(params)
    return e


regions, reasons, looks = [], [], {}


MAX_LAYER = 2  # MAX_REGION_LAYER in led.constants.ts: each layer is a WLED overlay segment
spans = []  # (layer, a, b) of every region placed, in beats


def free_lane(layer, a, b):
    """The lowest layer from `layer` up where [a, b) overlaps nothing (the app refuses
    overlaps on a layer; all regions here are on all strips and segments). When every
    one is taken, the layer (any) that frees up first and the beat it does: the region
    starts late there. None when no layer frees up before b."""
    start = {l: max([e for (ll, s, e) in spans if ll == l and s < b and e > a], default=a)
             for l in range(MAX_LAYER + 1)}
    free = [l for l in range(layer, MAX_LAYER + 1) if start[l] == a]
    if free:
        return free[0], a
    l = min(start, key=start.get)
    return (l, start[l]) if start[l] < b else None


def place(label, a, b, eff=None, automation=None, layer=0, parent=None, why=""):
    """Region over beats [a, b) (0-based), moved up to a free layer when it overlaps."""
    lane = free_lane(layer, a, b)
    if lane is None:
        print(f"skipped {label or 'copy'} at bars {a // 4 + 1}-{(b - 1) // 4 + 1}: every layer taken")
        return None
    layer, late = lane
    if late > a and automation:  # the curve goes on from where the region now starts
        automation = {k: cut(keys, beat_ms(late) - beat_ms(a)) for k, keys in automation.items()}
    a = late
    spans.append((layer, a, b))
    s, e = beat_ms(a), beat_ms(b)
    r = dict(id=str(uuid.uuid4()), songId=SONG["id"], startMs=round(s, 3), endMs=round(e, 3))
    if layer:
        r["layer"] = layer
    if parent:
        r["parentId"] = parent["id"]
    else:
        if eff.get("periodFit") and "period" not in eff:
            # the app plays `period`; it keeps it in step with periodFit (fitPeriod), so must we
            eff = dict(eff, period=(b - a) / eff["periodFit"])
        r.update(label=label, effect=eff)
        if automation:
            r["automation"] = automation
    regions.append(r)
    name = label or next(p["label"] for p in regions if p["id"] == r.get("parentId"))
    reasons.append({"beats": [a, b], "bars": [a // 4 + 1, (b - 1) // 4 + 1], "layer": layer,
                    "look": name, "why": why})
    return r


def open_runs(a, b):
    """The stretches of [a, b), a bar or longer, where an upper layer is free throughout."""
    out = []
    for i in range(a, b):
        free = {l for l in range(1, MAX_LAYER + 1)
                if not any(ll == l and s <= i < e for ll, s, e in spans)}
        if out and out[-1][1] == i and out[-1][2] & free:
            out[-1][1:] = [i + 1, out[-1][2] & free]
        elif free:
            out.append([i, i + 1, free])
    return [(x, y) for x, y, _ in out if y - x >= 4]


def look(key, a, b, label, make, automation=None, layer=0, why=""):
    """First use makes the look; later uses are linked copies. A copy of another length gets the
    original's curves cut or held, not stretched: with curves, each length is its own original."""
    if automation:
        key = (key, b - a, round((beat_ms(b) - beat_ms(a)) / 250))  # ms too: the tempo may change
    if key in looks:
        return place("", a, b, layer=layer, parent=looks[key], why=why)
    eff = make()
    r = place(label, a, b, eff, automation(beat_ms(b) - beat_ms(a)) if automation else None, layer, why=why)
    if r:
        looks[key] = r  # a skipped look is made again at its next use
    return r




# --- phrases (rekordbox, 1-based beats) to 0-based sections --------------------
phrases = [dict(p, a=p["beat"] - 1, b=min(N, p["endBeat"] - 1),
                fill=(p["fillBeat"] - 1) if p["fillBeat"] else None)
           for p in on_bars(SONG["phrases"]["phrases"], [b["bar"] for b in SONG["beats"]])]
# rekordbox sometimes splits a section into a 1-bar phrase (a fill of its own): merge it back
merged = []
for p in phrases:
    if merged and p["b"] - p["a"] <= 4 and p["kind"] in ("down", merged[-1]["kind"]):
        merged[-1]["b"] = p["b"]
        merged[-1]["fill"] = p["a"]  # the short phrase is the bigger section's fill
        continue
    merged.append(p)
phrases = [dict(p, fill=p["fill"] if p["fill"] is not None and p["fill"] < p["b"] else None)
           for p in merged if p["a"] < p["b"]]  # rekordbox's can run past the grid's last beat


def change(x, what=(DRUMS, BASS, VOX, OTHER, KICK)):
    """How much what plays changes at beat x: the stems and the kick, a bar after it against
    the bar before."""
    return sum(abs(mean(c, x, x + 4) - mean(c, x - 4, x)) for c in what) / len(what)


# a voice or a synth comes in on its own upbeat: only the drums and the bass tell the slip
moved = slips([p["a"] for p in phrases[1:]],
              lambda x: change(x, (DRUMS, BASS, KICK)) if 4 <= x <= N - 4 else 0)
for prev, p, by in zip(phrases, phrases[1:], moved):
    p["a"] = prev["b"] = min(N, max(prev["a"], p["a"] + by))
    prev["fill"] = prev["fill"] and max(prev["a"], prev["fill"] + by)
phrases = [dict(p, fill=p["fill"] if p["fill"] and p["fill"] < p["b"] else None) for p in phrases if p["a"] < p["b"]]
if not phrases:
    fail("rekordbox's phrases lie outside the song's beats: analyse it in rekordbox again")


# in rekordbox's Chorus also under a voice, and with a bass that rests between its slow notes (39226353
# bars 73-89, a drop to the DJ)
for p in phrases:
    if p["kind"] == "chorus":
        half_time(p["a"], p["b"], 0.6, 2)


def drop_bar(x):
    return HALF_TIME.issuperset(range(x, x + 4)) or drop_like(KICK, DRUMS, BASS, x, x + 4)


# Sections: rekordbox's phrases corrected by the stems. kind: intro, groove (an Up that
# keeps the intro's groove), up (a build), chorus (a drop), dip (one bar out between
# drops), down, outro. fills = rekordbox's fill-ins [(a, b)] inside the section.
sections = []
LEAD_IN = set()  # a Chorus whose kick and bass come a bar late: the bar before, a part of its own
LOWERED = False
JUMPS = False  # whether jumps_in() may start a drop: only once the song's limits are chosen
heard_end = max((i + 1 for i in range(N) if max(LOW[i], MID[i], HIGH[i]) > 0.1), default=0)


def still_kind(a, b):
    """What beats a to b are when they are neither drop nor build."""
    return "groove" if mean(KICK, a, b) >= 0.5 or mean(DRUMS, a, b) >= 0.7 else "down"


def add(s):
    prev = sections[-1] if sections else None
    # one build, and one fade to the end, however rekordbox cut it
    if prev and s["kind"] == prev["kind"] and s["kind"] in ("up", "outro"):
        prev["b"] = s["b"]
        prev["fills"] += s["fills"]
        prev["notes"] += s["notes"]
        return
    sections.append(s)


# where the outro at the song's end starts, over all its phrases
LAST_OUTRO = N
for p in reversed(phrases):
    if p["kind"] != "outro":
        break
    LAST_OUTRO = p["a"]


def cut_sections():
    """Fills `sections` from the phrases."""
    sections.clear()
    LEAD_IN.clear()
    for p in phrases:
        a, b = p["a"], p["b"]
        body_end = p["fill"] if p["fill"] is not None else b
        kind = "up" if p["kind"] in ("verse", "bridge") else p["kind"]
        notes = []
        prev_kind = sections[-1]["kind"] if sections else None
        bars = range(a, body_end - 3, 4)
        way_out = None
        if kind == "outro" and a < LAST_OUTRO or kind == "intro" and any(s["kind"] != "intro" for s in sections):
            # in the middle of a mash-up: no way out, no way in. Its light faded away under music that ran on
            # Nor a drop, with full kick and bass either (the DJ, 2026-12-28)
            kind = still_kind(a, body_end)
            notes.append(f"rekordbox calls it {p['kind'].title()} in the middle of the song: what plays")
        if kind == "outro" and prev_kind == "up" and sum(drop_bar(x) for x in bars) * 2 > len(bars):
            # a song that ends in its last drop: a build, then the fading outro over 15 bars of full kick
            # and bass (136719516 bar 81, a hot cue)
            kind = "chorus"
            notes.append("rekordbox calls it Outro but the build before it leads to kick and bass: a drop")
            b = body_end = max(x for x in bars if drop_bar(x)) + 4
            end = max(phrases[-1]["b"], heard_end)
            if b < end:  # what fades out after it
                way_out = dict(kind="outro", a=b, b=end, label=p["label"], fills=[], notes=[])
        if kind == "up" and prev_kind in ("chorus", "down", "up") and bars and sum(drop_bar(x) for x in bars) * 2 > len(bars):
            # a mash-up's "Verse" after a drop, with kick and bass in, is still the drop; after a break
            # or a build it is the drop itself (158998567 bar 126, a hot cue: a build look over a drop)
            kind = "chorus"
            notes.append("rekordbox calls it Up but kick and bass are in: a drop")
        s = dict(kind=kind, a=a, b=b, label=p["label"], notes=notes,
                 fills=[(p["fill"], b)] if p["fill"] is not None and p["fill"] < b else [])
        low = mean(LOW, a, body_end)
        if kind == "up" and low > 0.75 and (prev_kind in ("intro", "groove") or mean(BASS, a, body_end) < 0.5):
            s["kind"] = "groove"  # a steady kick without the build's rise (a verse without bass too)
            s["notes"].append(f"rekordbox calls it Up but the kick runs steady (low {low:.2f})")
        elif kind == "chorus":
            first = next((x for x in range(a, body_end - 3, 4) if drop_bar(x) or drop_starts(KICK, DRUMS, BASS, x)
                          or JUMPS and x <= a + 4 and jumps_in(KICK, DRUMS, BASS, x)), None)
            if first is not None:
                first = drop_start(KICK, DRUMS, BASS, change, a, first)
                if LOWERED:
                    s["notes"].append(f"no Chorus of the song is full: a drop by its own fullest one "
                                      f"(drums {DROP_DRUMS:.2f}, bass {DROP_BASS:.2f})")
            if first is None:
                s["kind"] = "up"
                s["notes"].append(f"rekordbox Chorus at bar {a // 4 + 1} without kick and bass together: still building")
            elif first > a:
                lead = dict(kind="up", a=a, b=first, label=p["label"], fills=[], notes=[
                    f"rekordbox Chorus, but kick and bass come in only at bar {first // 4 + 1}: build until then"])
                if first - a == 4 and prev_kind == "chorus":
                    lead.update(kind="dip", notes=["one bar without the full drop between two drops"])
                if first - a == 4 and lead["kind"] == "up":
                    LEAD_IN.add(a)
                add(lead)
                s["a"] = first
        elif kind == "down":
            half = a + (body_end - a) // 2
            if mean(LOW, half, body_end) > mean(LOW, a, half) + 0.2:
                s["kind"] = "up"
                s["notes"].append(f"rekordbox Down, but the kick comes back (low {mean(LOW, a, half):.2f} "
                                  f"to {mean(LOW, half, body_end):.2f}): a build")
        add(s)
        if way_out:
            add(way_out)

    # A "drop" under 8 bars right after a build, with no drop following, is the build's peak,
    # not a drop (the DJ's edit, song 236069467 bars 14-16: the build runs on to the break).
    i = 1
    while i < len(sections):
        s, prev = sections[i], sections[i - 1]
        nxt = sections[i + 1]["kind"] if i + 1 < len(sections) else None
        if s["kind"] == "chorus" and prev["kind"] == "up" and s["b"] - s["a"] < 32 and nxt not in ("chorus", "dip"):
            prev["b"] = s["b"]
            prev["fills"] += s["fills"]
            prev["notes"].append(f"kick and bass in only {(s['b'] - s['a']) // 4} bars before bar {s['b'] // 4 + 1}: "
                                 "the build's peak, not a drop")
            del sections[i]
            if nxt == "up":  # still one build, however rekordbox cut it (228382043 bars 39-63 climbed three times)
                prev["b"] = sections[i]["b"]
                prev["fills"] += sections[i]["fills"]
                prev["notes"] += sections[i]["notes"]
                del sections[i]
            continue
        if s["kind"] in ("up", "down") and (prev["kind"], nxt) == ("chorus", "chorus") and s["b"] - s["a"] <= 5:
            # half a bar of build and a strobe in the middle of a drop (11521445 bar 104)
            s.update(kind="dip", notes=s["notes"] + ["one bar between two drops: a down bar"])
        i += 1


cut_sections()
if not any(s["kind"] == "chorus" for s in sections):
    choruses = [(p["a"], p["b"]) for p in phrases if p["kind"] == "chorus"]
    limits = song_limits(KICK, DRUMS, BASS, choruses)
    LOWERED = limits != (DROP_DRUMS, DROP_BASS)
    if LOWERED:
        DROP_DRUMS, DROP_BASS = limits
        for a, b in choruses:
            half_time(a, b, DROP_BASS, 2)
        cut_sections()
if not LOWERED or not any(s["kind"] == "chorus" for s in sections):
    # last, or the one drop it finds would keep a song's others from its own lower limits (251345440)
    JUMPS = True
    cut_sections()

# After a drop the kick runs on without the bass and no other drop comes: the song's way out, no
# climb (20419457 bars 109-115 fell from the drop to 5 % light and rose again to nothing). Nor
# where the drums just run on into the outro (260325100 bars 101-108 climbed to the brightest
# light of the song's second half while the bass left), nor any other last part before the outro or
# the song's end: 193442525 climbed to 48 % light at bar 160, over nearly nothing, and fell back.
for i, s in enumerate(sections):
    prev, nxt = sections[i - 1]["kind"] if i else None, sections[i + 1]["kind"] if i + 1 < len(sections) else None
    steady = mean(KICK, s["a"], s["b"])
    if s["kind"] == "up" and (nxt in (None, "outro") or prev == "chorus" and nxt == "down" and steady >= 0.75):
        s["kind"], s["rest"] = still_kind(s["a"], s["b"]), True
        s["notes"].append("nothing follows to climb to: what plays, no build")

LONG = 64  # beats: 16 bars. No look stays longer than this (a 28-bar groove on one look was "too lazy")


def unlike(p, q):
    """The stems and the kick play clearly differently in two parts (as in stretches())."""
    return sum(abs(mean(c, *p) - mean(c, *q)) for c in (DRUMS, BASS, VOX, OTHER, KICK)) / 5 >= 0.2


def cut_at(a, b, lo, hi):
    """The bar of [a, b), between beats lo and hi, where the music changes most; a phrase
    rekordbox starts there counts extra, and decides when nothing changes."""
    starts = {p["a"] for p in phrases}
    return max((x for x in range(a, b, 4) if lo <= x <= hi), key=lambda x: change(x) + 0.1 * (x in starts))


def stretches(a, b):
    """[a, b) cut where what plays clearly changes, no piece under 4 bars or over LONG."""
    out = [a]
    for x in range(a + 16, b - 13, 4):  # the last piece may lack a fill's 2 beats
        if x - out[-1] >= 16 and change(x) >= 0.2 and change(x) >= max(change(x - 4), change(x + 4)):
            out.append(x)
    out.append(b)
    i = 0
    while i + 1 < len(out):
        x, y = out[i:i + 2]
        if y - x > LONG:
            out.insert(i + 1, cut_at(x, y, x + 32, min(x + LONG, y - 16)))
        i += 1
    return list(zip(out, out[1:]))


# A build is the climb into what follows, at most LONG. rekordbox calls whole verses Up too:
# in Destination Calabria (102289054) 28 bars of voice alone, then a full groove, then the roll
# were one build. What plays before the climb is a groove or a break of its own.
split = []
for s in sections:
    # no build after all, but its phrases were joined as one: a voice without a kick kept the look and
    # the lead's flashes of the groove after it (114538624 bars 36-63)
    own = stretches(s["a"], s["b"]) if s.get("rest") else []
    rest = any(still_kind(*p) != still_kind(*q) or still_kind(*q) == "groove" and unlike(p, q)
               for p, q in zip(own, own[1:]))
    # the DJ cut a 16-bar build where rekordbox's second phrase starts (39226353 bar 41): the last one climbs
    climb = [p["a"] for p in phrases if s["a"] + 16 <= p["a"] <= s["b"] - 28 and p["a"] not in LEAD_IN]
    climb = max(climb) if s["kind"] == "up" and s["b"] - s["a"] >= 48 and climb else None
    if not rest and not climb and (s["kind"] != "up" or s["b"] - s["a"] < LONG + 4):  # a slipped grid makes 16 bars a beat longer
        split.append(s)
        continue
    x = s["b"] if rest else climb if climb and s["b"] - climb <= LONG else cut_at(s["a"], s["b"], max(s["a"] + 16, s["b"] - LONG), s["b"] - 16)
    for a, b in stretches(s["a"], x):
        kind = still_kind(a, b) if rest else "groove" if mean(KICK, a, b) >= 0.5 else "down"
        # a fill in the first bar ended the phrase before the cut: half a bar of look, then the fill
        # (157526586 bar 32)
        fills = [(max(fa, a), min(fb, b)) for fa, fb in s["fills"] if fa < b and fb > a + 4]
        head = split[-1] if split and split[-1].get("last") and split[-1]["kind"] == kind \
            and (kind == "down" or not unlike(split[-1]["last"], (a, b))) else None
        if head:
            head["b"], head["last"] = b, (a, b)
            head["fills"] += fills
        else:
            split.append(dict(s, kind=kind, a=a, b=b, fills=fills, last=(a, b), notes=s["notes"] + (
                [] if rest else [f"a long Up: before its climb from bar {x // 4 + 1}, what plays"])))
    if not rest:
        split.append(dict(s, a=x, fills=[(max(fa, x), fb) for fa, fb in s["fills"] if fb > x]))
sections = split


def silent(fa, fb):
    return any(i in GAPS for i in range(fa, fb))


# a drop's last bars without a kick are the first of the break or build after it: its look ran on for two
# (246695722 bar 55, 162075258 bars 71-72)
for s, down in zip(sections, sections[1:]):
    x = s["b"]
    while x - 4 > s["a"] and sum(KICK[x - 4:x]) <= 1:
        x -= 4
    if s["kind"] == "chorus" and down["kind"] in ("down", "up") and s["b"] - x >= 8 and not silent(x, x + 8):
        s["b"] = down["a"] = x
        s["fills"] = [(fa, min(fb, x)) for fa, fb in s["fills"] if fa < x]
        down["notes"] = down["notes"] + [f"from bar {x // 4 + 1}, where the drop's kick stops"]

# a build whose last bars have the full kick and bass: the drop is in already (62622344 bar 85: a
# climb and a dark strobe over its first two bars)
for s, drop in zip(sections, sections[1:]):
    x = s["b"]
    while x - 4 > s["a"] and drop_bar(x - 4):
        x -= 4
    if (s["kind"], drop["kind"]) == ("up", "chorus") and x < s["b"]:
        s["b"] = drop["a"] = x
        s["fills"] = [(fa, min(fb, x)) for fa, fb in s["fills"] if fa < x]
        drop["notes"] = drop["notes"] + [f"kick and bass are in from bar {x // 4 + 1}"]


def stands_still(fa, fb):
    """Two bars or more of a drop without its kick, and the drums or the bass softer too."""
    return fb - fa >= 8 and all(sum(KICK[i:i + 4]) <= 1 for i in range(fa, fb, 4)) \
        and (mean(DRUMS, fa, fb) <= DROP_DRUMS or mean(BASS, fa, fb) < 0.5)


def leaves(b):
    """Kick and bass are out for the bar before beat b."""
    return sum(KICK[b - 4:b]) <= 1 and mean(BASS, b - 4, b) < 0.6


# --- step 1, the arrangement: breaks and grooves in a row are cut anew, as one, where what plays comes
# in or goes out. Every layer keeps to these edges and the effects add none (the DJ, 2026-12-28): the glow
# ended with the voice, the base look under it two bars later (142671348 bar 47). The edges of builds and
# drops stay.
PLAYING = {"voice": (VOX, 0.55, 1.1), "drums": (DRUMS, 0.6, 0.6), "bass": (BASS, 0.5, 0.6),
           "synth": (OTHER, 0.45, 0.5), "kick": (KICK, 0.5, 0.6)}  # what plays: from this level, its cut's worth
unsure = []  # (beat, what): where the arrangement does not fit what plays


def arrange(group):
    """The sections of `group` cut anew."""
    a, b = group[0]["a"], group[-1]["b"]
    bars = list(range(a, b, 4))
    on = {k: keep([mean(xs, x, min(b, x + 4)) > level for x in bars], 2) for k, (xs, level, _) in PLAYING.items()}
    known = [({s["a"] for s in group}, 0.2), ({p["a"] for p in phrases}, 0.6),
             ({min(range(N), key=lambda i: abs(BEAT[i] - x["start"] * 1000)) for x in DEEP["allin1"]["segments"]}, 0.2)]

    def moved(x):
        """How much what plays changes at beat x, two bars against two."""
        return sum(abs(mean(xs, x, x + 8) - mean(xs, x - 8, x)) for xs, _, _ in PLAYING.values()) / len(PLAYING)
    worth, why = [0.0], [[]]
    for i, x in enumerate(bars[1:], 1):
        turns = [k for k in PLAYING if on[k][i] != on[k][i - 1]]
        worth.append(sum(PLAYING[k][2] for k in turns) + 1.5 * moved(x)
                     + sum(w for at, w in known if any(abs(x - y) <= 1 for y in at)))
        why.append([f"{k} {'in' if on[k][i] else 'out'}" for k in turns])
    cuts = best_cuts(worth, LONG // 4)
    out = []
    for i, j in zip(cuts, cuts[1:] + [len(bars)]):
        x, y = bars[i], b if j == len(bars) else bars[j]
        own = max(group, key=lambda s: min(y, s["b"]) - max(x, s["a"]))  # the section most of it is in
        fills = [(max(fa, x), min(fb, y)) for s in group for fa, fb in s["fills"] if fa < y and fb > x + 4]
        out.append(dict(own, a=x, b=y, fills=fills, notes=own["notes"] + [f"cut here: {', '.join(why[i])}"] * bool(why[i])))
        for k in range(i + 2, j - 1):  # a bar beside an edge is its upbeat or its tail
            voice = on["voice"][k] != on["voice"][k - 1]
            if voice or moved(bars[k]) >= 0.3:
                unsure.append((bars[k], f"the voice comes {'in' if on['voice'][k] else 'to an end'}" if voice
                               else "what plays changes clearly"))
    return out


SOFT = ("groove", "down")
arranged, group = [], []
for s in sections + [None]:
    # a slipped grid between two: not one row of bars
    if group and not (s and s["kind"] in SOFT and s["a"] == group[-1]["b"] and (s["a"] - group[0]["a"]) % 4 == 0):
        arranged += arrange(group)
        group = []
    if s and s["kind"] in SOFT:
        group.append(s)
    elif s:
        arranged.append(s)
sections = arranged

# Fill-ins, corrected by the DJ's edits:
for s in sections:
    if s["kind"] == "chorus":
        # a fill where the drums keep going is no break in the drop: the drop runs through it
        s["fills"] = [f for f in s["fills"] if silent(*f) or mean(DRUMS, *f) <= DROP_DRUMS]
        # a bar where the drop stops for silent beats is a down bar even without rekordbox's fill
        taken = {i for fa, fb in s["fills"] for i in range(fa, fb)}
        for x in range(s["a"], s["b"] - 3, 4):
            stops = sum(i in GAPS for i in range(x, x + 4)) >= 2
            # kick or bass pause; a drum fill or the voice's bleed can hide the missing kick (83114349 bar 24)
            drops_out = mean(DRUMS, x, x + 4) < 0.6 or mean(BASS, x, x + 4) < 0.5 or not any(KICK[x:x + 4])
            if x not in taken and (stops or drops_out) and not drop_bar(x):
                s["fills"].append((x, x + 4))
        # down bars in a row are one: six had a rise and half a bar of drop look each (157128865
        # bars 66-71); and one overlapping rekordbox's fill left a dark beat (45819389 bar 57)
        joined = []
        for fa, fb in sorted(s["fills"]):
            last = joined[-1] if joined else None
            if last and (fa < last[1] or fa == last[1] and (
                    fb - last[0] <= 8 or silent(fa, fb) == silent(*last))):
                joined[-1] = (last[0], max(last[1], fb))
            else:
                joined.append((fa, fb))
        s["fills"] = joined
    elif s["kind"] == "up":
        # a build stays one region: only its last fill and silent ones cut it
        s["fills"] = [f for f in s["fills"] if silent(*f) or f[1] >= s["b"]]
    # a fill where the music runs on is a 2-beat flash at its end (the DJ's edits): the look
    # before it plays on through the fill-in's first beats. Not over two bars of a drop without its kick:
    # the full look ran on over them (68225382 bars 119-120)
    s["fills"] = [f if silent(*f) or s["kind"] == "chorus" and stands_still(*f)
                  else (max(f[0], f[1] - 2), f[1]) for f in s["fills"]]
    # kick and bass leave for a drop's last bar: the rise is that whole bar (the DJ, 2026-12-28)
    if s["kind"] == "chorus" and s["fills"] and s["fills"][-1] == (s["b"] - 2, s["b"]) and leaves(s["b"]):
        s["fills"][-1] = (max([s["b"] - 4] + [fb for _, fb in s["fills"][:-1]]), s["b"])


def body(s):
    """End of the section's music before the fill-ins at its end."""
    end = s["b"]
    for fa, fb in sorted(s["fills"], reverse=True):
        if fb == end:
            end = fa
    return end


def tail(s):
    """Where the kick of section s stops for its last 2 to 4 beats (under a half-time beat its bass), or
    None: a part of its own, as the DJ cut 39226353 (2026-12-28: bars 8, 16, 24, 56 ... from beat 3)."""
    half = slow(s["b"] - 16, s["b"])
    x = s["b"]
    while x > s["a"] and not (BASS[x - 1] > 0.5 if half else KICKED[x - 1]):
        x -= 1
    steady = half or mean(KICKED, x - 8, x) >= 0.75
    if s["b"] - x in (3, 4) and mean(BASS, x, s["b"]) >= 0.6:
        x = s["b"] - 2  # the bass plays on (the DJ, 2026-12-28, as in leaves())
    return x if 2 <= s["b"] - x <= 4 and x - 8 >= s["a"] and steady else None


def predrop_start(s):
    """Where the pre-drop at the end of build s starts: the bar before a drop that comes a bar late, else
    the last 1 or 2 bars whose drums are gone after they ran. None without one."""
    if "pre" in s:  # the DJ approved where it starts, or that there is none
        return s["pre"]
    if s["b"] - 4 in LEAD_IN:
        return s["b"] - 4
    x = s["b"]
    while x - 4 >= s["a"] + 8 and x > s["b"] - 12 and mean(DRUMS, x - 4, x) < 0.25:
        x -= 4
    return x if 4 <= s["b"] - x <= 8 and mean(DRUMS, x - 8, x) >= 0.45 else None


# drop phrases that sound alike with no stop between them are one part (the DJ, 39226353 bars 73-88)
joined = []
for s in sections:
    p = joined[-1] if joined else None
    if p and p["kind"] == s["kind"] == "chorus" and p["b"] == s["a"] and s["b"] - p["a"] <= LONG \
            and not unlike((p["a"], p["b"]), (s["a"], s["b"])) and not any(fb == p["b"] for _, fb in p["fills"]) \
            and (tail(p) is None or slow(p["a"], p["b"]) and slow(s["a"], s["b"])):
        joined[-1] = dict(p, b=s["b"], fills=p["fills"] + s["fills"], notes=p["notes"] + s["notes"])
    else:
        joined.append(s)
sections = joined
for s in sections[:-1]:
    x = tail(s) if s["kind"] in ("intro", "groove", "chorus", "down") else None
    if x is not None and not any(fa < x < fb for fa, fb in s["fills"]):
        s["fills"] = [f for f in s["fills"] if f[1] <= x] + [(x, s["b"])]

NAMES = {"intro": "Intro", "groove": "Groove", "up": "Build", "chorus": "Drop", "dip": "Stop",
         "down": "Break", "outro": "Outro"}


def approved(parts):
    """The sections as the DJ left the arrangement: its regions' edges, and their kinds by name. One of
    another name is what the generator had there."""
    kinds = {name.lower(): kind for kind, name in NAMES.items()}
    near = lambda ms: min(range(N + 1), key=lambda i: abs(beat_ms(i) - ms))
    out, after_fill = [], None  # after_fill: the generator's section a fill just interrupted
    for p in sorted(parts, key=lambda p: p["startMs"]):
        a, b = near(p["startMs"]), near(p["endMs"])
        if a >= b:
            continue
        own = max(sections, key=lambda s: min(b, s["b"]) - max(a, s["a"]))
        named = re.search(rf"\b(pre-drop|fill|{'|'.join(kinds)})\b", p["label"].lower())
        name = named and named[1]
        last = out[-1] if out and out[-1]["b"] == a else None
        # a fill may also open its part: a drop that starts with a silent bar (199481233 bar 89)
        opens = name == "fill" and own["a"] == a and own["kind"] != "up"
        if name in ("fill", "pre-drop") and last and not opens:
            last["b"] = b
            last["fills"].append((a, b))
            if last["kind"] == "up":
                last["pre"] = a
            after_fill = own
            continue
        kind = kinds.get(name, own["kind"])
        if last and after_fill is own and last["kind"] == kind:  # the part goes on after its fill
            last["b"] = b
            last.pop("pre", None)
        else:
            # a build's fills are not in the arrangement: its own stay
            fills = [f for f in own["fills"] if kind == own["kind"] == "up" and a <= f[0] and f[1] < b]
            out.append(dict(own, a=a, b=b, kind=kind, fills=fills + [(a, b)] * opens,
                            notes=own["notes"] + ["edges approved by the DJ"]))
        after_fill = own if opens else None
    for s in out:
        if s["kind"] == "up":
            s.setdefault("pre", None)
    return out


if DJ_PARTS:
    sections = approved(DJ_PARTS)
    unsure = []

if os.environ.get("SHOW_GEN_ARRANGEMENT"):
    # step 1 alone, for the DJ to judge by ear (2026-12-28): one line, a region per part, each a plain
    # color of its own, the stops too
    PLAIN = [[255, 0, 0], [0, 80, 255], [255, 170, 0], [170, 0, 255], [0, 255, 60], [255, 0, 130], [0, 220, 255],
             [255, 80, 0]]
    parts = []
    for s in sections:
        at = s["a"]
        # a build's fills are its effects' own business, but for its pre-drop
        pre = predrop_start(s) if s["kind"] == "up" else None
        stops = s["fills"] if s["kind"] != "up" else [(pre, s["b"])] * (pre is not None)
        for x, y in sorted(stops) + [(s["b"], s["b"])]:
            last = y == s["b"] and s is not sections[-1] and sections[sections.index(s) + 1]["kind"] == "chorus"
            stop = "Pre-drop" if last and y - x >= 4 else "Fill"
            parts += [(at, x, NAMES[s["kind"]], s)] * (x > at) + [(x, y, stop, s)] * (y > x)
            at = y
    for i, (x, y, name, s) in enumerate(parts):
        place(f"{i + 1} {name}", x, y, effect("Solid", [PLAIN[i % len(PLAIN)]]),
              why="; ".join([f"arrangement only: {name.lower()}, rekordbox phrase {s['label']}"] + s["notes"]))
    json.dump({"songId": SONG["id"], "palette": [M, A], "regions": regions, "reasons": reasons, "design": {},
               "doubts": [f"arrangement at bar {x // 4 + 1}: {what}, no region starts there" for x, what in unsure]},
              open(OUT, "w"))
    for r in reasons:
        print(f"bars {r['bars'][0]:3}-{r['bars'][1]:3} {r['look']}")
    sys.exit(0)

runs = []
for i, s in enumerate(sections):
    joins = runs and i > 0 and sections[i - 1] is runs[-1][-1]
    if s["kind"] == "chorus" and joins:
        runs[-1].append(s)
    elif s["kind"] == "chorus":
        runs.append([s])
    elif s["kind"] == "dip" and joins:
        runs[-1].append(s)

# A drop run = the choruses (and dips) between two other sections. Runs that sound
# alike get the same looks; a different-sounding run gets other ones.
FEATURES = (LOW, MID, HIGH, VOX, DRUMS, BASS, OTHER)
clusters = []  # [features of the first run of each sound, ...]
# the outro runs until the music has ended, also past rekordbox's last phrase
if sections and sections[-1]["kind"] == "outro":
    sections[-1]["b"] = max(sections[-1]["b"], heard_end)
# the intro's one rise out of the dark, over all its phrases
INTRO = [s for i, s in enumerate(sections) if all(x["kind"] == "intro" for x in sections[:i + 1])]

for run in runs:
    drops = [s for s in run if s["kind"] == "chorus"]
    f = [sum(mean(xs, s["a"], body(s)) for s in drops) / len(drops) for xs in FEATURES]
    for c, known in enumerate(clusters):
        if sum((x - y) ** 2 for x, y in zip(f, known)) ** 0.5 < 0.2:
            break
    else:
        c = len(clusters)
        clusters.append(f)
    for i, s in enumerate(drops):
        s["cluster"], s["run_end"], s["run_i"] = c, body(drops[-1]), i
        # 8-bar blocks the run played before this phrase: the looks alternate on across phrases
        s["run_blocks"] = sum(-(-(d["b"] - d["a"]) // 32) for d in drops[:i])
        s["run_last"] = i == len(drops) - 1 > 0
        s["last_run"] = run is runs[-1]
        s["run_long"] = i == len(drops) - 1 and body(s) - drops[0]["a"] >= LONG

# --- the song's own patterns ---------------------------------------------------------
# The show's shape comes from these, not from a fixed template (the DJ, 2026-12-22: every
# song had the same structure): looks change where the music's pattern changes, accents
# land on the riff's own notes, builds grow with what rises.
HITS = {k: FACTS["hits"].get(k) or FACTS["hits"]["kick"] for k in ("kick", "hat", "bass", "lead")}
MELODY = FACTS.get("melody") or [None] * N
OFFSET = max(-60, min(60, FACTS["gridOffsetMs"]))  # the hits sit this far after the grid
LEAD_PLAYS = FACTS["stemDb"].get("other", 0) > -20  # not only bleed from the other stems


# --- parts that sound alike anywhere in the song look alike (the DJ, 2026-12-29) ----------------------
def likeness(j, i):
    """How alike sections j and i sound, 0..1: levels, rhythm, melody and the stems' curves, the shorter one
    repeated over the longer. Fill-ins do not count. 0 where other instruments play, but in drops."""
    if sections[i]["kind"] != "chorus" and unlike(*((s["a"], s["b"]) for s in (sections[j], sections[i]))):
        return 0.0
    p, q = sorted((sections[j], sections[i]), key=lambda s: s["b"] - s["a"])
    turn = max(1, (p["b"] - p["a"]) // 4 * 4)
    in_fill = lambda s, x: any(fa <= x < fb for fa, fb in s["fills"])
    beats = [(p["a"] + t % turn, q["a"] + t) for t in range(q["b"] - q["a"])]
    beats = [(x, y) for x, y in beats if not in_fill(p, x) and not in_fill(q, y)]
    if len(beats) < 4:
        return 0.0
    off = sum(math.sqrt(sum((c[x] - c[y]) ** 2 for x, y in beats) / len(beats)) for c in FEATURES) / len(FEATURES)
    level = max(0.0, 1 - 2 * off)
    both = power = 0.0
    for h in (FACTS["hits"].get(k) for k in ("kick", "snare", "hat", "bass", "lead")):
        for u, v in ((h[4 * x + n], h[4 * y + n]) for x, y in beats for n in range(4)) if h else ():
            both += 2 * u * v
            power += u * u + v * v
    rhythm = both / power if power else 1.0
    notes = [round(MELODY[x] - MELODY[y]) % 12 == 0 for x, y in beats if None not in (MELODY[x], MELODY[y])]
    score = (level + rhythm) / 2
    if len(notes) >= 8:
        score = 0.4 * level + 0.4 * rhythm + 0.2 * sum(notes) / len(notes)
    # the voice's and the synth's own curves, 4 points a beat: one line sung differently is never the same (a
    # fifth of the pairs over SAME were), but this alone takes no pair under 0.75
    for c in (FACTS[k] for k, stem, least in (("voice", "vocals", -25), ("sound", "other", -20))
              if k in FACTS and FACTS["stemDb"].get(stem, 0) > least):  # not only bleed
        def at(beat, n):
            ms = beat_ms(beat) + (beat_ms(beat + 1) - beat_ms(beat)) * n / 4
            return c["level"][min(len(c["level"]) - 1, int(ms / c["stepMs"]))]
        gaps = [(at(x, n) - at(y, n)) ** 2 for x, y in beats for n in range(4)]
        score = min(score, 1 - 0.25 * math.sqrt(sum(gaps) / len(gaps)))
    return score


def added(j, i):
    """What plays in section i and not in j, the first of voice, drums, bass and synth."""
    p, q = ((s["a"], body(s)) for s in (sections[j], sections[i]))
    return next((k for k, (xs, on, _) in PLAYING.items() if k != "kick"
                 and mean(xs, *q) > on >= mean(xs, *p) and mean(xs, *q) - mean(xs, *p) >= 0.15), None)


for i, t in enumerate(twins([s["kind"] for s in sections], likeness)):
    if t:
        s, (j, much) = sections[i], t
        s["twin"], s["extra"] = j, added(j, i) if much < SAME and s["kind"] in SOFT + ("chorus",) else None
        s["notes"] = s["notes"] + [f"{much:.2f} like bar {sections[j]['a'] // 4 + 1}: its look"
                                   + f", {s['extra']} on top" * bool(s["extra"])]
        if s["kind"] == "chorus":
            s["cluster"] = sections[j]["cluster"]
shown = {}  # a section's start beat -> the base look it got: (key, role, colors swapped)


def twin_look(s):
    """The base look of the part `s` sounds like, or None."""
    return shown.get(sections[s["twin"]]["a"]) if "twin" in s else None


def hit(src, s):
    return HITS[src][s] if 0 <= s < len(HITS[src]) else 0.0


def bar_vec(x):
    """The bar from beat x as rhythm: kick, hat, bass and lead strength on its 16 sixteenths."""
    return [hit(k, s) for k in ("kick", "hat", "bass", "lead") for s in range(4 * x, 4 * x + 16)]


def alike(u, v):
    """Cosine likeness of two rhythms, 1 when the same."""
    nu, nv = math.sqrt(sum(p * p for p in u)), math.sqrt(sum(q * q for q in v))
    return sum(p * q for p, q in zip(u, v)) / (nu * nv) if nu and nv else float(nu == nv)


def motif(a, b):
    """How many bars (1, 2, 4 or 8) the music over beats [a, b) takes to repeat: the length
    whose bars come back most alike, a longer one only when clearly better. 4 when too short."""
    bars = list(range(a, b - 3, 4))
    best, out = -1.0, 4
    for L in (1, 2, 4, 8):
        pairs = [(bars[i], bars[i + L]) for i in range(len(bars) - L)]
        if len(pairs) < 2:
            continue
        score = sum(alike(bar_vec(x), bar_vec(y)) for x, y in pairs) / len(pairs)
        if score > best + 0.03:
            best, out = score, L
    return out


def units(a, b):
    """[a, b) cut into the music's own units (half its motif, 2 to 4 bars: a 4-bar riff is often
    a call and its answer), each labelled by its pattern: 0, 1, 2 (alike units share a label:
    the A B A B of the music). Told apart without the kick, which plays the same in all."""
    U = 4 * min(4, max(2, motif(a, b) // 2))
    protos, out = [], []
    for x in range(a, b, U):
        y = min(b, x + U)
        if out and y - x < 8:  # a stub under 2 bars joins the unit before
            out[-1][1] = y
            continue
        v = [q for bx in range(x, max(x + 1, y - 3), 4) for q in bar_vec(bx)[16:]]
        like = [alike(v[:len(p)], p[:len(v)]) for p in protos]
        # 0.9: in 25433969's drops a call and its answer are 0.82-0.87 alike, repeats 0.94-0.96
        if like and (max(like) >= 0.9 or len(protos) == 3):
            lab = like.index(max(like))
        else:
            lab = len(protos)
            protos.append(v)
        out.append([x, y, lab])
    return out


def leader(a, b):
    """What carries [a, b): the voice where it sings most of it, else the lead or the bass,
    whichever plays more notes where the kick does not (what gives a riff its shape)."""
    if mean(VOX, a, b) > 0.6:
        return "vocal"
    off = lambda src: sum(hit(src, s) * (1 - hit("kick", s)) for s in range(4 * a, 4 * b))
    return "lead" if LEAD_PLAYS and off("lead") > off("bass") else "bass"


def accents(a, b, src):
    """The sixteenths of [a, b) where `src`'s riff has its accents: the slots strongest across
    the motif's repeats (so the light keeps the riff's shape), at most 2 a bar and half
    a beat apart (calm, never a strobe), fired only where the note really plays."""
    n = 16 * motif(a, b)
    reps = range(4 * a, 4 * b, n)
    tmpl = [sum(hit(src, r + k) for r in reps) / len(reps) for k in range(n)]
    chosen = []
    for k in sorted(range(n), key=lambda k: -tmpl[k]):
        if tmpl[k] < 0.45 or len(chosen) >= 2 * n // 16:
            break
        if all(abs(k - c) >= 2 for c in chosen):
            chosen.append(k)
    return sorted(r + k for r in reps for k in chosen if r + k < 4 * b and hit(src, r + k) >= 0.3)


def slot_ms(s):
    i, j = divmod(s, 4)
    return beat_ms(i) + (beat_ms(i + 1) - beat_ms(i)) * j / 4 + OFFSET


def spikes(a, b, slots, top, decay=0.5):
    """Brightness keyframes over beats [a, b): dark, up at once on each slot's note (top: a
    value, or one per slot) and falling fast over `decay` beats or until the next note."""
    s0, L = beat_ms(a), beat_ms(b) - beat_ms(a)
    keys = [kf(0, 0)]
    for i, s in enumerate(slots):
        t = max(0, slot_ms(s) - s0)  # the kicks can sit a little before the grid
        nxt = slot_ms(slots[i + 1]) - s0 if i + 1 < len(slots) else L
        end = min(nxt - 2, t + (beat_ms(s // 4 + 1) - beat_ms(s // 4)) * decay, L)
        if len(keys) == 1 and t <= 1 < end:  # a note on the very start: lit from there
            keys = [kf(0, top(s) if callable(top) else top, -0.6), kf(end, 0)]
            continue
        if t <= keys[-1]["t"] + 1 or end <= t + 1:
            continue
        keys += [kf(t - 1, 0), kf(t, top(s) if callable(top) else top, -0.6), kf(end, 0)]
    return keys if len(keys) > 1 else None


def sound_line(src, a, b):
    """How `src` (vocal, lead, bass) goes over beats [a, b), as (ms from a, 0..1) points: how loud the
    voice sings, how high the notes go between the lowest and highest there. None when it hardly
    plays or stays on one note."""
    s0 = beat_ms(a)
    if src == "vocal":
        # up exactly when the voice comes in, as its glow (per half beat the size rose up to a beat
        # before it: 29982795 bar 164), then falling over a beat: it swells with a line, not a syllable
        step, level = FACTS["voice"]["stepMs"], FACTS["voice"]["level"]
        fall, pts = step / (beat_ms(a + 1) - s0), []
        for i in range(math.ceil(s0 / step), math.floor(beat_ms(b) / step) + 1):
            v = level[i] if i < len(level) else 0
            pts.append((i * step - s0, max(v, pts[-1][1] - fall) if pts else v))
        vals = [v for _, v in pts]
        return pts if max(vals) - min(vals) >= 0.3 else None
    # a value per beat, not per half: a bass between the kicks made Bars Jump brightest there, and the
    # timing check's next try threw out the look (25433969, 153295592, with notes made from their hits)
    times = [beat_ms(i) for i in range(a, b + 1)]
    vals, least = [], 0.2
    if notes := FACTS.get("notes"):
        for t, e in zip(times, times[1:]):
            heard = sorted(n for n in notes[src][round(t / notes["stepMs"]):round(e / notes["stepMs"])] if n is not None)
            vals.append(heard[len(heard) // 2] if heard else None)
        least = 3  # semitones
    if src == "lead" and sum(v is not None for v in vals) * 2 < b - a:  # chords: how bright it sounds
        vals, least = MELODY[a:b], 0.2
    known = [v for v in vals if v is not None]
    if len(known) * 2 < b - a or max(known) - min(known) < least:
        return None
    low, high, last, out = min(known), max(known), known[0], []
    for t, v in zip(times, vals):
        last = last if v is None else v  # a rest holds the note before it
        out.append((t - s0, (last - low) / (high - low)))
    return out + [(beat_ms(b) - s0, out[-1][1])]


MUSIC_SIZE = os.environ.get("SHOW_GEN_SIZE", "1") == "1"


def size_curve(key, role, a, b, src, lands=False):
    """Keyframes for `key`'s Size following `src` over beats [a, b) (the DJ, 2026-12-27: the song's
    patterns on more than brightness), around the size the look has; None when it has no such
    slider, pulses (another size moves its peak off the beat) or `src` gives no line. `lands`: a
    drop starts here, its first bar no smaller than the look is."""
    name = pick(key, role)
    first = CATALOG["fxdata"][FX.index(name)].split(";")[0].split(",")
    if not MUSIC_SIZE or len(first) < 2 or first[1].split("=")[0] not in ("Size", "Width") \
            or not can_turn(key, role) or not (pts := sound_line(src, a, b)):
        return None
    size = make(key, role)[1]()["ix"]
    low, high = size * 0.5, min(255, size * 1.4)
    if lands and size:  # under a voice that comes in later it opened at half its light (255244447 bar 58)
        bar, own = beat_ms(a + 4) - beat_ms(a), (size - low) / (high - low)
        pts = [(t, max(v, own * min(1, 2 - t / bar))) for t, v in pts]
    return [kf(t, round(low + v * (high - low))) for t, v in simplify(pts, 0.15)]


FOLLOWS = {"vocal": "the voice", "lead": "the lead melody", "bass": "the bass line"}


MUSIC_COUNT = os.environ.get("SHOW_GEN_COUNT", "1") == "1"
MAX_COPIES = 6  # MAX_LOOK_COPIES in fest-looks.ts


def note_counts(a, b, src):
    """How many notes `src` plays in each bar of its motif over beats [a, b), the repeats averaged: the
    riff's own shape, one number a bar."""
    L = motif(a, b)
    bars = [sum(hit(src, s) > 0.45 and hit(src, s - 1) <= 0.45 for s in range(4 * x, 4 * x + 16))
            for x in range(a, b - 3, 4)]
    return [sum(bars[i::L]) / len(bars[i::L]) for i in range(min(L, len(bars)))]


def count_curve(key, role, a, b, src):
    """Keyframes for `key`'s Copies: as many shapes in a bar as the riff has notes there, up to 2 more or fewer
    than the look has. They change on the bar lines only. None without the slider or a riff whose bars
    differ (2026-12-29, awaiting the DJ's verdict)."""
    name = pick(key, role)
    params = CATALOG["fxdata"][FX.index(name)].split(";")[0].split(",")
    if not MUSIC_COUNT or len(params) < 5 or params[4] != "Copies" or b - a < 16:
        return None
    notes = note_counts(a, b, "lead" if src == "vocal" else src)
    low, high = min(notes), max(notes)
    if high - low < 1.5:
        return None
    own = min(MAX_COPIES, max(1, make(key, role)[1]()["c3"]))
    least, most = max(1, own - 2), min(MAX_COPIES, own + 2)
    keys = []
    for i, x in enumerate(range(a, b, 4)):
        n = round(least + (notes[i % len(notes)] - low) / (high - low) * (most - least))
        if not keys or keys[-1]["v"] != n:
            keys.append(kf(beat_ms(x) - beat_ms(a), n))
    return keys if len(keys) > 1 else None


def rising(a, b):
    """What grows over [a, b): ("drums" | "lead" | "vocal", the bar it starts climbing), the
    one growing most from the first quarter to the last; (None, None) when nothing grows."""
    q = max(4, (b - a) // 4 // 4 * 4)
    drums = [(hit("kick", 4 * i) + sum(hit("hat", 4 * i + j) + hit("kick", 4 * i + j) for j in range(1, 4))) / 4
             for i in range(N)]
    curves = {"drums": drums, "lead": OTHER, "vocal": VOX}
    grow = {k: mean(c, b - q, b) - mean(c, a, a + q) for k, c in curves.items()}
    what = max(grow, key=grow.get)
    if grow[what] < 0.15:
        return None, None
    c, low = curves[what], mean(curves[what], a, a + q)
    start = next((x for x in range(a, b - 7, 4) if mean(c, x, x + 4) > low + 0.3 * grow[what]), a)
    return what, start


# --- looks ---------------------------------------------------------------------
# Each role has a pool; pick() takes the effect the fewest other songs use, so every
# song's show differs. Calm on purpose: no strobes (NO_GO), periods in beats.
def pool(pattern, *extra):
    return [n for n in FX if re.fullmatch(pattern, n)] + [n for n in extra if n in FX]


# Effects with one job, kept out of the open pools: hits, risers, the meter (its Level is
# the build's curve) and the DJ's heartbeat
SPECIAL = ("Fest Heartbeat", "Fest White Hit", "Fest Hit Hold", "Fest Fill Up", "Fest Ramp", "Fest Shake Fill",
           "Fest Note Build", "Fest Meter")
# The main looks draw from the whole catalog the app can draw (Fest and Beat effects, about
# 250): the DJ, 2026-12-23, "you have 250 effects, why can't you find different ones for the
# songs". What suits a role is measured (role_setting), not listed by name.
OPEN = [n for n in FX if n in PROFILES and n not in SPECIAL]
# What opens evenly from nearly dark to at least half the strip with one slider, measured over the whole
# catalog, without strobes, glitter and rainbows: with only the first five every song's build looked the
# same. Shared with Versions: the slider, and the beats a cycle takes to stay calm. Awaiting the DJ's verdict
OPENINGS = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                       "../../src/frontend/utils/openings.json"), encoding="utf8"))
USUAL_OPENINGS = ("Fest Meter", "Fest Spotlight", "Fest Ends", "Fest Center Burst", "Fest Stripes")
NEW_OPENINGS = os.environ.get("SHOW_GEN_OPENINGS", "1") == "1"
# into a drop, over a few beats: those that stay calm at a beat a cycle
LEAD_OPENS = [n for n, o in OPENINGS.items() if o["period"] == 1] if NEW_OPENINGS else USUAL_OPENINGS
# role: (pool, period, colors, label)
ROLES = {
    # grooves, by what plays: kick alone (a look pulsing on the beat), bass in (moving),
    # synth-led (still: no pulse of its own). Period 2: the DJ's edit of the kick pulse (song
    # 236069467, 2026-12-21)
    "pulse": (OPEN, 2, "M", "Kick pulse"),
    "motion": (OPEN, 2, "MA", "Bass groove"),
    "flow": (OPEN, 8, "MA", "Synth flow"),
    "accent": (OPEN, 2, "A", "Accent"),
    "hats": (pool("", "Fest Twinkle", "Fest Shimmer", "Fest Sparkle Base", "Fest Sparks", "Fest Glitter",
                  "Fest Sparks Mix"), 0.5, "W", "Hats"),
    # something growing from empty to full over the build, its opening slider (OPENINGS) automated:
    # Level, Width (Ends close in, Center Burst rings up to a solid fill) or Stripes' Duty. No Pulse
    # Wave: fully open it gives 20 % light, the others 50-80 % (111332310 bars 49-55 never rose)
    "build": (pool("", *(OPENINGS if NEW_OPENINGS else USUAL_OPENINGS)), 1, "A", "Build"),
    # ix = Density (Sparks: Count): denser towards the drop
    "build_top": (pool(r"Fest Sparks(?!.*Swell)( .*)?", "Fest Glitter", "Fest Twinkle", "Fest Chase Sparkle",
                       "Fest Sparkle Base"), 1, "W", "Glitter"),
    "drop_base": (OPEN, 1, "MA", "Drop"),
    "drop_half": (OPEN, 2, "MA", "Drop"),  # half time: on the slow beat
    "drop_overlay": (OPEN, 2, "A", "Drop accent"),
    # quick sparkle-like, never a solid flash (the DJ's bar-32 edit)
    "drop_fill": (pool(r"Fest Sparks(?!.*Swell)( .*)?", "Fest Glitter", "Fest Chase Sparkle", "Fest Twinkle",
                       "Fest Sparkle Base", "Fest Ripple"), 0.25, "MA", "Drop fill"),
    # rising into what follows: Comet lands on the far end at the cycle end
    "fillup": (pool("", "Fest Fill Up", "Fest Ramp", "Fest Shake Fill", "Fest Comet", *LEAD_OPENS), None, "A",
               "Fill"),
    # into a drop: they climb from dark to full over the fill, by themselves or with their slider
    # (LEAD_OPENS); measured over two beats, Comet only gets to a third. No Fills Rush Mix or Sweep In Duo:
    # each time they fell back before the drop
    "lead_in": (pool("", "Fest Fill Up", "Fest Ramp", "Fest Shake Fill", "Fest Fills Sweep Out Spread",
                     *LEAD_OPENS), None, "A", "Fill"),
    # no Comet or Meteor: at half the light a drop still full of drums went nearly dark (27108009, bar 97)
    "rise": (pool("", "Fest Fill Up", "Fest Ramp"), 8, "W", "Rise"),
    "break": (OPEN, 8, "MA", "Break"),
    "heartbeat": (pool("", "Fest Heartbeat"), 1, "M", "Heartbeat"),  # the DJ's own pick, not rotated
    "vocal": (OPEN, 4, "AM", "Vocal"),
}
# role-specific settings that make an effect fit its job
TUNE = {"Fest Meter": dict(c1=40, c2=120), "Fest Spotlight": dict(c3=16), "Fest Sparkle Base": dict(c2=0)}



def tune(role, name):
    """Only in builds and on top of another look: as a break's own look Sparkle Base without its
    base glow gave 2 % light for 100 bars (193442525), and Spotlight pulsed."""
    if role == "drop_fill" and name == "Fest Sparkle Base":
        return dict(c2=48)  # its stock glow is as bright as the drop, without one the bar is black
    return TUNE.get(name, {}) if role in ("build", "build_top", "hats") else {}


# The brightness plan: the light (0-1, all LEDs' mean, see light.ts) each role's look averages.
# Read off the DJ's own versions of 25433969 and 236069467: breaks and grooves about 0.2,
# drops 0.25-0.5, the outro under 0.2. Builds, impacts and fills keep the DJ's own curves.
LIGHT = {"pulse": 0.18, "motion": 0.25, "flow": 0.2, "accent": 0.08, "hats": 0.08, "break": 0.18,
         "vocal": 0.2, "drop_base": 0.4, "drop_half": 0.4, "drop_overlay": 0.32}
LAST_DROP = 1.2  # the song's last drop run over the ones before it
OUTRO = 0.16
BUILD_TOP = 0.65  # the light a build climbs to: Ends and Meter, fully open, lit the whole strip (232476182 bar 114)
INTRO_TOP = 0.2  # the light an intro's rise ends at
FILL_LIGHT = 0.1  # least light of a drop's down bar look before its fade
# Slider settings of light.ts VARIANTS
SETTINGS = {"stock": {}, "copies": dict(c3=31), "wide": dict(ix=200), "full": dict(ix=200, c3=31),
            # the DJ's kick pulse (song 236069467): full Tail and Amount, most Copies, wide
            "tuned": dict(ix=112, c1=255, c2=255, c3=31)}
# On the beat, or it looks late: a Swell is dark on the beat and peaks halfway to the next
BEAT_ROLES = ("pulse", "motion", "accent", "drop_base", "drop_half", "drop_overlay")
# looks made to move on the beat, and the Fade/Swell envelopes: never in quiet parts
BEAT_MOTION = re.compile(r"\b(Sweep|Swing|Bounce|Sway|Jump|Glide|Orbit|Rush|Pulse|Chase|Scan|Wipe|Running|Odd Even"
                         r"|Step|Bump|Accent|Collide|Laser|Fade|Swell)\b|^Beat (?!Dynamic)")
# one even movement a cycle, no steps and no envelope
SLOW_GLIDE = re.compile(r"^Fest \w+ (Sweep|Sway|Orbit)( (In|Out|Mix|Duo|Spread|Hue))*$")
picked, taken = {}, set()


def fill_setting(name):
    """The mildest setting that gives a drop's down bar light to fade from: Ripple's 1 % read as
    the hard black the DJ never wants there. None when the effect has none."""
    return next((n for n, p in PROFILES.get(name, {}).items()
                 if n in SETTINGS and n not in ONE_JOB and p["light"] >= FILL_LIGHT), None)


def sliders(name, setting_name):
    """What a slider setting (SETTINGS, or one of light.ts ownSettings) sets."""
    return SETTINGS[setting_name] if setting_name in SETTINGS else PROFILES[name][setting_name]["set"]


OWN = os.environ.get("SHOW_GEN_OWN", "1") == "1"  # a slider setting of the song's own
settings_of = {}  # (role, effect) -> its setting in this show
ways = {}  # (role, effect) -> how many settings suit: how many songs it can be another look in


def role_setting(role, name):
    """The slider setting `role` plays this effect with, None if none suits: of those that do the one the
    fewest other songs play, so the same effect is another look in another song."""
    if (role, name) not in settings_of:
        found = role_first(role, name)
        own = [n for n in PROFILES.get(name, {}) if n.startswith("own")] if OWN else []
        if found != "tuned" and role in LIGHT and role != "vocal" and not tune(role, name):
            light = LIGHT[role] * (LAST_DROP if role.startswith("drop") else 1)
            least = light * (DROP_REACH if role.startswith("drop") else 1)
            own = [n for n in own if PROFILES[name][n]["light"] >= least and suits(role, name, n)
                   and not strobes(role, name, n) and not stands(role, name, n)]
            ways[role, name] = len(own) + 1
            order = [found] * (found is not None) + own
            k = (SEED + zlib.crc32(name.encode())) % len(order) if order else 0
            songs = lambda n: USED_SETTINGS.get(slider_key(name, n), 0)
            found = min(order[k:] + order[:k], key=songs, default=None)
            if not found and name in PICKED.get(ROLES[role][3], ()):
                found = "stock"  # the DJ's own pick for this kind of part: no rule here knows better
        settings_of[role, name] = found
    return settings_of[role, name]


def slider_key(name, setting_name):
    e = effect(name, [M], **sliders(name, setting_name))
    return f"{name}|{e['ix']} {e['c1']} {e['c2']} {e['c3']}"


def role_first(role, name):
    """The mildest usual setting that gives `role` its light with this effect, None if it can't."""
    if role == "drop_fill" and name in PROFILES:
        return "stock" if fill_setting(name) else None
    if role not in LIGHT or name not in PROFILES or tune(role, name):
        return "stock"
    if role == "pulse" and re.match(r"Fest (Bars|Dots) Pulse", name) and "Swell" not in name:
        p = PROFILES[name]["tuned"]
        return "tuned" if max(p["motion"], p["depth"]) >= ALIVE else None
    found = setting({n: p for n, p in PROFILES[name].items() if n in SETTINGS},
                    LIGHT[role] * (LAST_DROP if role.startswith("drop") else 1))
    return found if found and suits(role, name, found) else None


# looks peaking between the beats start at their peak (startCycle), so it lands on the beat; left out as
# before with 0. Over 42 songs 61 effects instead of 46 on the parts with a beat, none off it, a third
# fewer retries
SHIFT = os.environ.get("SHOW_GEN_SHIFT", "1") == "1"


def off_beat(peak, period):
    return min(peak, 1 - peak) * period > 1 / 12


def start_at(role, name, setting_name, period):
    """Where in its cycle a look starts, so that its peak lands on the beat; None: at its start."""
    if not SHIFT or role not in BEAT_ROLES or not period or name not in PROFILES:
        return None
    pulses, peak = pulsing(role, name, setting_name)
    return round(peak, 3) if pulses and off_beat(peak, period) else None


# stories that hit or burst: only where the music does. The water and the drifting cloths were drawn for
# the breaks and shown to the DJ as such (2026-12-29): one slow wave over 8 beats is no pulse
BURSTS = ("Fest Crash", "Fest Echo", "Fest Firework", "Fest Supernova", "Fest Storm", "Fest Shockwave", "Fest Big Bang")
FOR_BREAKS = ("Fest Tide", "Fest Flood", "Fest Curtains", "Fest Kaleido")


def suits(role, name, found):
    """The effect does `role`'s job with this setting."""
    if role in ("flow", "break", "vocal") and name in BURSTS or role in BEAT_ROLES and name in FOR_BREAKS:
        return False
    if role in ("flow", "break") and name in FOR_BREAKS:
        return True
    if role in BEAT_ROLES and "Swell" in name:
        return False
    # Swing with a Fade envelope peaks between the beats in the song's colors though its white
    # profile peaks on them (the timing check: 57081165, 39226353, 49043902, 265787543)
    if role in BEAT_ROLES and re.search(r"\bSwing\b.*\bFade\b", name):
        return False
    p = PROFILES[name][found]
    pulses, peak = pulsing(role, name, found)
    moves = p["motion"] >= ALIVE
    # a look that pulses must peak on the beat, as the Swell rule says, within one frame of the
    # timing check (1/12 beat) at the role's own period (Laser peaks at 0.6 of its cycle: 19
    # looks between the beats on 39226353)
    if role in BEAT_ROLES and pulses and off_beat(peak, ROLES[role][1]) and not SHIFT:
        return False
    # quiet parts show what plays, never a pulse of their own (no Fade or Swell variant even
    # where a milder setting hides it); the vocal glow is soft: slow breathing, little motion
    # Nor beat-locked motion: a jump once a cycle measures as near still (Dots Jump: 0.25)
    # but gliding slowly with soft edges is calm (sliders of light.ts ownSettings): 17 effects for the
    # breaks of 1050 songs, nearly every one the same as another song's. Awaiting the DJ's verdict
    calm = role != "vocal" and SLOW_GLIDE.search(name) and p.get("sharp", 1) <= 0.25
    if role in ("flow", "break", "vocal") and BEAT_MOTION.search(name) and not calm:
        return False
    if role in ("flow", "break") and pulses:
        return False
    if role == "vocal" and (p["motion"] > 1 or p["depth"] > 0.4):  # Glow breathes at 0.37
        return False
    if role == "pulse" and not pulses or role in ("motion", "drop_base", "drop_half") and not moves:
        return False
    # in quiet parts the light follows the music: a slow drift is alive enough
    return max(p["motion"], p["depth"]) >= (ALIVE / 2 if role in ("flow", "break") else ALIVE)


def strobes(role, name, setting_name=None):
    """The look blinks too fast at this role's period. No wider setting instead: there the copies
    merge into one still wall (Dots Swing, 14780634)."""
    p = PROFILES.get(name, {}).get(setting_name or role_setting(role, name), {})
    return role in LIGHT and p.get("blinks", 0) > MAX_BLINKS * ROLES[role][1]


def stands(role, name, setting_name=None):
    """A drop look that reads as a still wall: Glow's faint breath (182477226, 23 bars of plain blue),
    31 beams melted into one (Beams Sweep, 158274133 bar 49). Measured in color: in white they move."""
    p = PROFILES.get(name, {}).get(setting_name or role_setting(role, name), {})
    return role in ("drop_base", "drop_half") and p.get("swing", 1) < 0.4


def bri(key, role, values, k=1):
    """Brightness values for `key`'s look at `k` times its role's light, in the proportions of
    `values`; as they are when the look was not measured."""
    name = pick(key, role)
    if role not in LIGHT or name not in PROFILES or tune(role, name):
        return values
    # drops aim higher than the light they are picked by: fit's pulsing drop looks dip between
    # the kicks, so at the picked light 7 drops of the batch came out a hair under their builds
    k *= DROP_LIFT if role.startswith("drop") else 1
    p = PROFILES[name][role_setting(role, name) or "stock"]
    # a second color lights more LEDs: grooves on Beat Chase stood at 60 % light, over the drops (234165036 bar 9)
    full = p.get("both", p["light"]) if len(ROLES[role][2]) > 1 else p["light"]
    return scaled(values, full, LIGHT[role] * k)


BUILD = float(os.environ.get("SHOW_GEN_BUILD", 1))  # run.mjs turns builds that outshine their drop down
DROP_LIFT = float(os.environ.get("SHOW_GEN_DROP_LIFT", 1.15))


RECENT_SONGS = json.load(open(sys.argv[6])).get("recentSongs", []) if len(sys.argv) > 6 else []
borrowed = set()  # the recent songs this show already took an effect (family) from


def recent_now():
    """The recent songs' effects, weighted as db.ts does, a song this show already borrowed
    from four times: when the batch has used every suitable effect, a show takes its repeats
    from several songs, never one earlier song's whole look (song 9 got song 2's three main
    looks back)."""
    if not RECENT_SONGS:
        return RECENT
    out = {}
    for i, names in enumerate(RECENT_SONGS):
        w = (4 if i in borrowed else 1) / (i + 1)
        for n in names:
            out[n] = out.get(n, 0) + w
    return out


# looks the timing check found between the beats in an earlier try (run.mjs)
AVOID = set(filter(None, os.environ.get("SHOW_GEN_AVOID", "").split("|")))


# Fit scoring: a beat look's light over one cycle (light.ts `env`), laid over the region's
# sixteenths, against the kick there. Before it, the beat looks' light followed the kick at
# 0.06 (correlation, light.ts hitFit) over the Christmas batch: on the beat, but deaf to it.
# Each role keeps its period: by kick alone fit would put every look on every beat, and the DJ
# set the kick pulse to 2 beats (calm, not hectic)
FIT_PERIODS = {r: (ROLES[r][1],) for r in ("pulse", "drop_base", "drop_half", "drop_overlay", "motion", "accent")}
FIT_TOP = int(os.environ.get("SHOW_GEN_FIT_TOP", 6))  # how far down the variety ranking fit may reach (1: off)
FIT_GAIN = 0.05  # how much better a fit must be to pass a more varied effect
DROP_REACH = float(os.environ.get("SHOW_GEN_DROP_REACH", 0.85))  # share of the drop light a fit drop look must give
span = None  # the beats [a, b) the look being picked is first used over (use())
period_of = {}  # key -> the period fit chose


def fit(role, name, setting_name, period, a, b, start=0):
    """Correlation of the look's light with the kick over beats [a, b), None when unknown."""
    prof = PROFILES.get(name, {}).get(setting_name, {})
    if "env" not in prof or b - a < 4:
        return None
    kick = [hit("kick", s) for s in range(4 * a, 4 * b)]
    out = None
    # its light, or for a steady look its movement (on the beat when it steps on the beat); a
    # pulsing one by its light alone: Bars Swing Out Fade Spread steps on the beat but its Fade
    # envelope peaks between them (13 kick pulses off the kick on 57081165)
    env = prof.get("env2", prof["env"]) if two_colors(role) else prof["env"]
    curves = (env,) if pulsing(role, name, setting_name)[0] else (env, prof.get("flux"))
    for curve in curves:
        if not curve:
            continue
        n = len(curve)
        # a sixteenth's share of the curve: the frames it spans, averaged
        per = max(1, round(n * 0.25 / period))
        x = [sum(curve[(int(((s - 4 * a) / 4 / period + start) % 1 * n) + j) % n] for j in range(per)) / per
             for s in range(4 * a, 4 * b)]
        c = pearson(x, kick)
        if c is not None and (out is None or c > out):
            out = c
    return out


def on_beat(role, name, setting_name, period):
    """A pulsing look's peak lands within 1/12 beat of the beat at this period (role_setting's rule)."""
    pulses, peak = pulsing(role, name, setting_name)
    return not pulses or not off_beat(peak, period)


def best_fit(order, role, key):
    """Among the first FIT_TOP of `order`, the effect and period whose light follows the kick
    best; the most varied one unless another fits clearly better."""
    if role not in FIT_PERIODS or not span:
        return order[0], None
    a, b = span
    scored = []
    for rank, name in enumerate(order[:FIT_TOP]):
        found = role_setting(role, name)
        # a drop look fit chooses must give the drop its full light: pulsing ones that only come
        # near it made 3 more drops dimmer than their builds over the Christmas batch
        if (rank and found and role.startswith("drop") and name in PROFILES
                and PROFILES[name][found]["light"] < LIGHT[role] * LAST_DROP * DROP_REACH):
            continue
        for period in FIT_PERIODS[role]:
            start = start_at(role, name, found, period) if found else None
            if not found or start is None and not on_beat(role, name, found, period):
                continue
            f = fit(role, name, found, period, a, b, start or 0)
            if f is not None:
                scored.append((f, -rank, name, period))
    if os.environ.get("SHOW_GEN_DEBUG"):
        print(f"fit {key} {role} span={span} " + ", ".join(f"{n.removeprefix('Fest ')}/{p}={f:.2f}" for f, _, n, p in sorted(scored, reverse=True)[:6]), file=sys.stderr)
    if not scored:
        return order[0], None
    first = max((x for x in scored if x[2] == order[0]), default=None)
    top = max(scored)
    if first and top[0] < first[0] + FIT_GAIN:
        top = first
    return top[2], top[3]


SIMILAR = float(os.environ.get("SHOW_GEN_SIMILAR", 0.25))  # profile distance under which two looks look alike


def look_vec(n, setting_name="stock"):
    """A look as a point, near ones look alike (seenAs in light.ts): its shapes, movement and light over a cycle."""
    v = PROFILES[n].get(setting_name) or PROFILES[n]["stock"]
    return ([math.log2(1 + v.get("shapes", 0)), 2 * v.get("lit", 0), v.get("sharp", 0), min(v["motion"], 4) / 2, v["depth"]]
            + [x / 3 for x in v.get("env", [0] * 32)[::4]] + [x / 3 for x in v.get("flux", [0] * 32)[::4]])


# the looks of this show and, at their stock sliders, of the song before
seen_looks = [look_vec(n) for n in (RECENT_SONGS[0] if RECENT_SONGS else []) if n in PROFILES]


def alike_seen(n, role):
    """`n` with the sliders it gets in `role` looks like a look of this show or of the song before."""
    return n in PROFILES and any(math.dist(look_vec(n, role_setting(role, n)), v) < SIMILAR for v in seen_looks)


def pick(key, role):
    """The effect of `key` (a role in one place: same key, same effect, linked looks)."""
    if key not in picked:
        # a family's variants share the timing a retry found off the beat (Bars Swing Out Fade
        # Spread, then Bars Swing In Fade Mix on 57081165)
        avoid = {fx_family(n) for n in AVOID}
        suited = [n for n in ROLES[role][0] if role_setting(role, n) and fx_family(n) not in avoid]
        recent = recent_now()
        picks = LIKED.get(ROLES[role][3], {})  # what the DJ picked for this kind of part counts like many songs
        likes = {n: TASTE.get(n, 0) + PICK * liking(picks, n) for n in suited}
        beside = {n for names in RECENT_SONGS[:1] for n in names}
        used = {n: (USED.get(n, 0) + JOB * JOBS.get(f"{ROLES[role][3]}|{n}", 0)) / ways.get((role, n), 1)
                for n in suited}
        # builds and fills move the slider themselves: their stored values say nothing
        played = {n: USED_SETTINGS.get(slider_key(n, role_setting(role, n)), 0) for n in suited if role in LIGHT}
        rank = lambda names: ranked(names, used, taken, SEED + zlib.crc32(key.encode()), likes, recent, played, beside)
        order = rank(suited)
        # left out only now, not from the pool: a smaller pool turns the seed's order, and with it
        # the looks of songs that had no strobing one (25433969, approved)
        # Beat Dynamic draws every hue: 100 bars of break in brown and green (193442525). In drops
        # it stays, the DJ approved it there (25433969)
        calm = [n for n in suited if not strobes(role, n) and not stands(role, n)
                and (n != "Beat Dynamic" or role.startswith("drop"))]
        order = [n for n in order[:FIT_TOP] if n in calm] or rank(calm)
        if key == "intro" and order:  # an opening of the song's own (the DJ, 2026-12-28): what fewest songs open with
            order = rank(calm)  # without the looks the DJ never wants
            opened = {n: (INTROS.get(fx_family(n), 0), OPENED.get(n, 0)) for n in order}
            order = [n for n in order if opened[n] == min(opened.values())]
        # different means looks different: one too close to a look of this show or of the song
        # before goes behind the rest (stable sort keeps the variety ranking otherwise)
        # beat roles keep fit's choice: there visual distance cost fit 0.07 and brought looks
        # between the beats back (the batch: 9 to 23 of them)
        # nor the build: its few looks have one job, and Center Burst, pushed forward, peaked
        # between the beats in 5 of 9 songs
        if role not in FIT_PERIODS and role != "build":
            order.sort(key=lambda n: alike_seen(n, role))
        name = None
        if order:
            name, period = best_fit(order, role, key)
            if period:
                period_of[key] = period
        if name is None:  # none suits: any of the pool
            name = choose(ROLES[role][0], USED, taken, SEED + zlib.crc32(key.encode()), TASTE, recent)
        if name is None:
            fail(f"no effect for {role} on this strip's catalog")
        picked[key] = name
        taken.add(name)
        if name in PROFILES:
            seen_looks.append(look_vec(name, role_setting(role, name)))
        if ROLES[role][0] is OPEN:  # a main look; the few fills and risers every song shares do not count
            borrowed.update(i for i, names in enumerate(RECENT_SONGS)
                            if fx_family(name) in {fx_family(n) for n in names})
    return picked[key]


def colors(spec):
    c = {"M": M, "A": A, "W": W}
    return [c[spec[0]], K, c[spec[1]] if len(spec) > 1 else K]


def two_colors(role):
    return len(ROLES[role][2]) > 1


def pulsing(role, name, setting_name):
    """(the look pulses, where in its cycle it peaks), measured in as many colors as `role` plays it. A Fade or Swell variant pulses whatever
    its setting: drawn in white its dense settings hardly dip, but in the song's two colors the
    envelope shows (Beams Swing In Fade Mix, reversed, peaked between the beats on 57081165)."""
    p = PROFILES[name][setting_name]
    if two_colors(role) and "peak2" in p:
        return p["depth2"] >= ALIVE or bool(re.search(r"\b(Fade|Swell)\b", name)), p["peak2"]
    if re.search(r"\b(Fade|Swell)\b", name):
        return True, PROFILES[name]["stock"]["peak"]
    return p["depth"] >= ALIVE, p["peak"]


def can_turn(key, role):
    """`key`'s look may run backwards: it moves but does not pulse (light.ts profiles). Nor one drawn from
    noise: backwards that is another patch, Aurora's at 40 % of the light (208483693 bars 57-62)."""
    name = pick(key, role)
    if re.match(r"Fest (Aurora|Noise|Clouds)\b", name):
        return False
    found = role_setting(role, name)
    return name in PROFILES and found in PROFILES[name] and not pulsing(role, name, found)[0]


def answer(role):
    """`role`'s colors swapped: a look answering its call."""
    c = colors(ROLES[role][2])
    return [c[2] if c[2] != K else (A if c[0] == M else M), K, c[0]]


def make(key, role, col=None, **params):
    """(label, maker) for the effect picked for `key`."""
    name = pick(key, role)
    _, period, spec, label = ROLES[role]
    period = params.pop("period", period_of.get(key, period))
    found = role_setting(role, name) or "stock"
    kw = sliders(name, found) | tune(role, name) | params
    start = start_at(role, name, found, period)
    if start is not None:
        kw["startCycle"] = start
    return f"{label}: {name.removeprefix('Fest ')}", lambda: effect(name, col or colors(spec), period, **kw)


def use(key, role, a, b, automation=None, layer=0, why="", at="", **params):
    """`at`: another brightness of the same effect, a look of its own."""
    global span
    outer, span = span, (a, b)
    label, mk = make(key, role, **params)
    span = outer
    return look(key + at, a, b, label, mk, automation, layer, why)


stays = {"key": None, "end": -9, "beats": 0, "part": None, "other": False}  # the groove or break look on
part_looks = {}  # (key, its part of the song) -> on the key's other look


def own_look(key, x, y, part, like=None):
    """`key` for beats [x, y) of `part` (a, b), or its other look: where the part before had it and sounds
    clearly different (83114349 bar 9: the kick comes in under the intro's look), and after 32 bars on
    one (193442525 stood 73 bars of break on Plasma). `like`: the look of the part it sounds like."""
    on = key == stays["key"] and x - stays["end"] <= 4
    if (key, part) not in part_looks:
        new = on and stays["part"] != part and unlike(stays["part"], part)
        part_looks[key, part] = like.endswith("_other") if like else stays["other"] ^ new if on else False
    beats = stays["beats"] if on and part_looks[key, part] == stays["other"] else 0
    if beats and beats + y - x > 2 * LONG:  # with this part counted: 29982795 stood 40 bars (97-136) on one
        part_looks[key, part] ^= True
        beats = 0
    other = part_looks[key, part]
    stays.update(key=key, end=y, beats=beats + y - x, part=part, other=other)
    return key + "_other" * other


def ramp(a, b, A_, B_, lo, hi):
    """Keyframes for [a, b) of a straight lo..hi line over [A_, B_) (numbers or colors)."""
    def at(x):
        u = max(0, x - A_) / max(1, B_ - A_)
        if isinstance(lo, list):
            return [round(l + (h - l) * u) for l, h in zip(lo, hi)]
        return round(lo + (hi - lo) * u)
    return [kf(0, at(a)), kf(beat_ms(b) - beat_ms(a), at(b))]


def lead_in(a, b, why):
    """The fill into a drop: one look growing from dark to full, held in the accent color for half of it,
    then up to white. Another effect for each drop; always Comet and a strobe was too much the same
    (the DJ, 2026-12-28)."""
    key = f"lead_in{a}"
    L = beat_ms(b) - beat_ms(a)
    hold = beat_ms(a + (b - a) // 2) - beat_ms(a)
    auto = {"bri": [kf(0, 100), kf(hold, 100), kf(L, 180)], "col0": [kf(0, A), kf(hold, A), kf(L, W)]}
    name = pick(key, "lead_in")
    if name in LEAD_OPENS:
        auto[OPENINGS[name]["slider"]] = [kf(0, 10), kf(L, 255)]
    label, mk = make(key, "lead_in", **({"period": 1} if name in LEAD_OPENS else {"periodFit": 1}))
    eff = mk()
    if eff.get("periodFit"):
        eff.pop("period", None)  # place() fits it
    place(label, a, b, eff, auto, why=why + ": into the drop, growing to full, then white")


DIM_DRUMS = 0.4  # part of its light a still look keeps while drums, bass or a voice play alone
GLIMMER = 50  # brightness of a stop fill's beats while a synth plays on at its loudest


def fill(a, b, why, in_drop=False):
    """A fill-in over beats [a, b): stop hits when the music stops (in a drop quick
    sparkles in the drop look's colors, fading out over the silent beats), else a
    calm fill-up rise."""
    gaps = [i for i in range(a, b) if i in GAPS]
    if gaps and in_drop:
        s = beat_ms(a)
        bri = []
        # own region: each fill's silent beats differ. Never a hard black in a drop's down
        # bar (the DJ's bar 32 edit): full on the playing beats, a fade over each silent run.
        for i in range(a, b):
            if i not in gaps:
                bri += [kf(beat_ms(i) - s, 255), kf(beat_ms(i + 1) - s - 1, 255)]
                continue
            if i - 1 not in gaps:
                bri.append(kf(beat_ms(i) - s, 255))
            if i + 1 not in gaps:
                bri.append(kf(beat_ms(i + 1) - s - 1, 0))
        dense = dict(ix=140, c1=200) if pick("drop_fill", "drop_fill") == "Fest Glitter" else {}
        dense = SETTINGS[fill_setting(pick("drop_fill", "drop_fill")) or "stock"] | dense
        label, mk = make("drop_fill", "drop_fill", **dense)  # in the drop base colors (MA)
        place(label, a, b, mk(), {"bri": bri},
              why=f"{why}; in a drop: quick sparkles in the drop's colors, fading over silent beats "
                  f"{[g - a + 1 for g in gaps]}")
        return
    if not gaps:
        name = pick("fill", "fillup")
        opens = {OPENINGS[name]["slider"]: (10, 255)} if name in LEAD_OPENS else {}
        use("fill", "fillup", a, b, lambda L: {k: [kf(0, x), kf(L, y)] for k, (x, y) in
                                               ({"bri": (120, 255)} | opens).items()},
            why=why + "; music keeps going: a fill-up rise", **({"period": 1} if opens else {"periodFit": 1}))
        return
    s = beat_ms(a)
    bri = []
    for i in range(a, b):
        t0, t1 = beat_ms(i) - s, beat_ms(i + 1) - s
        if i not in gaps:
            bri += [kf(t0, 255), kf(t1, 40)]
        else:  # only the kick stops: a dim light follows the synth (the DJ, 2026-12-28), black in silence
            bri += [kf(t0 + p["t"], p["v"]) for p in vocal_bri(i, i + 1, GLIMMER, "sound")[0]]
    place("Fill stop", a, b, effect("Solid", [M]), {"bri": bri},
          why=f"{why}; beats {[g - a + 1 for g in gaps]} without a beat: a dim light as loud as the synth, black in silence")


def pieces(s):
    """The section's beats without its fill-ins: [(a, b), ...]."""
    out, x = [], s["a"]
    for fa, fb in sorted(s["fills"]):
        if fa > x:
            out.append((x, fa))
        x = max(x, fb)
    if x < s["b"]:
        out.append((x, s["b"]))
    return out


def build(s, base):
    """A build grows with what really rises in it (a drum roll, a riser synth, the voice),
    from where that starts climbing to the drop: something opening from empty to full,
    getting brighter, its color moving to the drop's; glitter only when the hats get denser. Before the rise,
    what plays, by the music's own units, held low."""
    parts = pieces(s)
    if not parts:
        return
    a, end = s["a"], parts[-1][1]
    what, rise = rising(a, end)
    rise = a  # one look for the part: arrange() cut off what plays before the climb
    # the opening follows a riser that swells, not a bed as loud from the start: 14 of the batch's 18
    # such builds stood open from their first beat, one closed towards the drop (114538624 bar 13)
    step, level = FACTS["sound"]["stepMs"], FACTS["sound"]["level"]
    bed = level[int(beat_ms(rise) / step):int(beat_ms(end) / step)]
    n = max(1, len(bed) // 4)
    swells = what == "lead" and mean(bed, 0, n) < 0.65 and mean(bed, len(bed) - n, len(bed)) > mean(bed, 0, n) + 0.15
    # a pull-back only where the music pulls back: silent beats before what follows
    back = [i for i in range(end - 2, end) if i in GAPS]

    def out(keys, x, y):
        if y < end or not back or y - x < 4:
            return keys
        return keys[:-1] + [kf(beat_ms(back[0]) - beat_ms(x), keys[-1]["v"]), kf(keys[-1]["t"], 0)]
    grows = {"drums": "the drums roll in", "lead": "the lead swells", "vocal": "the voice builds",
             None: "nothing rises on its own"}[what]
    for x, y in parts:
        sx = x
        grower = pick("build", "build")
        slider, period = OPENINGS[grower]["slider"], OPENINGS[grower]["period"]
        label, mk = make("build", "build", period=period)
        opening = ramp(sx, y, rise, end, 10, 255)
        full = PROFILES.get(grower, {}).get("open", {}).get("light", 0)
        top = 255 * min(1, BUILD_TOP / full if full else 1) * BUILD
        # opens as far as the riser has swelled; Stripes always from nearly dark to full (the DJ, 2026-12-28),
        # and so do the looks added since:
        # with a loud riser they stood thick from the first beat and flickered between the beats
        if swells and grower in USUAL_OPENINGS and grower != "Fest Stripes":
            opening = [kf(p["t"], 10 + round(p["v"] * 245 / 255)) for p in vocal_bri(sx, y, 255, "sound")[0]]
        light = out(ramp(sx, y, rise, end, round(110 * BUILD), round(top)), sx, y)
        place(label, sx, y, mk(), {slider: opening,
                                   "bri": light,
                                   "col0": ramp(sx, y, rise, end, A, M)},
              why=base + f": build from bar {rise // 4 + 1}, where {grows}: opening to full by the drop")
    # before the glitter: the voice matters more when only one layer is left
    # and soft, on top of an opening look: the drop must stay the brighter one
    vocal_overlay(a, end, base, 0.5)
    hats = [sum(hit("hat", 4 * i + j) for j in range(4)) for i in range(N)]
    if mean(hats, end - 8, end) > mean(hats, a, a + 8) + 0.5:
        for x, y in (r for part in parts for r in open_runs(*part)):
            label, mk = make("build_top", "build_top")
            place(label, x, y, mk(), {"ix": ramp(x, y, a, end, 0, 170), "bri": out(ramp(x, y, a, end, 40, 210), x, y)},
                  layer=2, why=base + ": the hats get denser: glitter getting denser too")


def riff(key, role, a, b, src, top, why, layer=1, col=None, decay=0.5):
    """`key`'s look on `layer` over [a, b), its brightness flashing on `src`'s accents (the
    riff's shape). Own region: its curve follows these notes. False when the riff has none."""
    slots = accents(a, b, src)
    keys = spikes(a, b, slots, top, decay)
    if not keys:
        return False
    label, mk = make(key, role, col=col)
    place(label, a, b, mk(), {"bri": keys}, layer=layer,
          why=why + f": flashing on the {src}'s accents (a {motif(a, b)}-bar riff)")
    return True


# the drop look on air; "other": the sounds now on their other look
held = {"name": None, "beats": 0, "end": 0, "other": set()}


def on_air(name, x, lead):
    """The drop still shows look `name` at beat x. A down bar does not make it new: Beams Sweep ran 31
    bars around three (162075258 bar 41). Sung drops keep theirs, and so does a look on for only a
    few bars before it (approved: 25433969, bars 53-80)."""
    carries = lead != "vocal" and held["beats"] >= 16
    return name == held["name"] and x - held["end"] < (9 if carries else 4)


def next_drop_look(key, x, coming, lead):
    """`key`, or its other look when that one has carried the drop for 16 bars: 58 of the
    batch's 207 drop runs ran 16 to 32 bars on one effect (117927501). After 8 bars the look only
    varies (the DJ, 2026-12-29), see drop()."""
    now = picked.get(key + ("_other" if key in held["other"] else ""))
    if on_air(now, x, lead) and held["beats"] + min(32, coming) > LONG:
        held["other"] ^= {key}


def drop_key(c, role):
    """The look of drop sound `c`."""
    return f"drop{c}_{'half_' if role == 'drop_half' else ''}0"


HITS_OF = {"drums": "kick", "bass": "bass", "synth": "lead"}  # whose notes show what a part adds to its twin


def drop(s, base):
    """A drop by its own music: one effect a part, varied every 8 bars (the other way or in swapped
    colors). The direction follows no music (the DJ, 2026-12-29). No white hits on top: the DJ
    does not want them (2026-12-28). A phrase where kick and bass ease off rises gently under the voice."""
    a, b, c = s["a"], s["b"], s["cluster"]
    lead = leader(a, body(s))
    why = f"{base}: drop sound {c + 1} (alike drop runs share looks), led by the {lead}"
    k, at = (LAST_DROP, "_last") if s["last_run"] else (1, "")
    bars = range(a, body(s) - 3, 4)
    # the phrase as a whole, too: bars a hair under the limits put a full drop at 3 % light (27108009
    # bar 97)
    if s["run_last"] and sum(drop_bar(x) for x in bars) * 2 < len(bars) \
            and not drop_like(KICK, DRUMS, BASS, a, body(s)):
        x = next(x for x in bars if not drop_bar(x))
        # one rise, as a build: a down bar without a kick cut it after two beats (144165591 bar 48)
        eases = x if x - a >= 8 else a
        s["fills"] = [f for f in s["fills"] if f[1] <= eases or silent(*f) or f[1] >= b]
        if x - a >= 8:  # still the full drop before it eases off (144165591 bars 41-47)
            drop(dict(s, b=x, fills=[f for f in s["fills"] if f[0] < x], run_last=False, run_long=False), base)
            s = dict(s, a=x, fills=[f for f in s["fills"] if f[1] > x])
            a = x
        for pa, pb in pieces(s):
            label, mk = make("rise", "rise")
            place(label, pa, pb, mk(), {"bri": ramp(pa, pb, a, b, 30, 170)},
                  why=why + ": kick and bass ease off: rising gently under the vocal")
        vocal_overlay(a, b, base)
        return
    if s["last_run"]:
        why += ", the song's last drop: brighter"
    if s["run_i"] == 0:  # every run starts on its sound's own look
        held.update(name=None, other=set())
    if like := twin_look(s):
        held["other"] = held["other"] - {like[0].removesuffix("_other")} | (
            {like[0].removesuffix("_other")} if like[0].endswith("_other") else set())
    for pa, pb in pieces(s):
        role = "drop_half" if slow(pa, pb) else "drop_base"
        key = drop_key(c, role)
        if pa == a:
            next_drop_look(key, a, body(s) - a, lead)
        key += "_other" if key in held["other"] else ""
        shown.setdefault(a, (key, role, False))
        level = bri(key, role, [255], k)[0]
        # one effect a part; after 32 beats it goes on the other way, or with its colors swapped where
        # it pulses: backwards a pulse peaks between the beats (Laser on 39226353). Not another
        # effect (the DJ, 2026-12-29)
        turn = {"dir": -1} if can_turn(key, role) else {"col": answer(role)}
        for x in range(pa, max(pa + 1, pb - 15), 32):
            y = x + 32 if x + 48 <= pb else pb
            before = held["beats"] if on_air(picked[key], x, lead) else 0
            turned = (before + 8) // 32 % 2 == 1  # a fill or down bar cut a few beats off the 32
            held.update(name=picked[key], beats=before + y - x, end=y)
            label, mk = make(key, role, bri=level, **(turn if turned else {}))
            unit_why = f"{why} ({(y - x) // 4} bars)" + (
                (", the other way" if "dir" in turn else ", colors swapped") + " after 8 bars" if turned else "")
            size = size_curve(key, role, x, y, lead, lands=s["run_i"] == 0 and x == a)
            if size:
                place(label, x, y, mk(), {"ix": size}, why=f"{unit_why}, its size following {FOLLOWS[lead]}")
            elif count := count_curve(key, role, x, y, lead):
                place(label, x, y, mk(), {"c3": count}, why=f"{unit_why}, as many shapes as the riff has notes in a bar")
            else:
                look(f"{key}{at}{'_turned' if turned else ''}", x, y, label, mk, why=unit_why)
        if s.get("extra") in HITS_OF:  # a soft second look, no hits: they were strobe-like (the DJ, 2026-12-28)
            label, mk = make("groove_accent", "accent", bri=bri("groove_accent", "accent", [130])[0])
            place(label, pa, pb, mk(), layer=1, why=f"{why}: the {s['extra']} its twin has not")
    if lead == "vocal" or s.get("extra") == "voice":
        vocal_overlay(a, b, base)
    # the DJ, 2026-12-21: a drop repeats its unit, and its last 32 beats bring in something
    # gently rising. Only where a run is long enough to have settled, and a layer is free
    if s["run_long"] and body(s) - a >= 32:
        x = body(s) - 32
        for pa, pb in pieces(s):
            for fa, fb in open_runs(max(pa, x), pb) if pb - max(pa, x) >= 4 else []:
                label, mk = make("build_top", "build_top")
                place(label, fa, fb, mk(), {"ix": ramp(fa, fb, x, body(s), 0, 140),
                                            "bri": ramp(fa, fb, x, body(s), 20, 150)}, layer=2,
                      why=why + ": the run's last 8 bars, glitter gently rising")


VOICE_PEAK = float(os.environ.get("SHOW_GEN_VOICE_PEAK", 0.7))  # a sung line's loudest bar reaches this


def vocal_overlay(a, b, why, k=1):
    """A soft glow on layer 2 over the bars where the vocal stem sings, `k` times its light."""
    bars = list(range(a, b, 4))
    sings = [mean(VOX, x, min(b, x + 4)) > 0.55 for x in bars]
    # one quiet bar between sung bars is a breath, not the end of the line
    for i in range(1, len(sings) - 1):
        if not sings[i] and sings[i - 1] and sings[i + 1]:
            sings[i] = True
    i = 0
    while i < len(bars):
        if not sings[i]:
            i += 1
            continue
        j = i
        while j + 1 < len(bars) and sings[j + 1]:
            j += 1
        start, end = bars[i], min(b, bars[j] + 4)
        # a pad or riser in the vocal stem, not a singer (the DJ on 249627288 bars 15-20: "not needed
        # here"): as loud as 0.55-0.66 all along, where the song's voice reaches 0.97
        if max(mean(VOX, x, min(b, x + 4)) for x in bars[i:j + 1]) < VOICE_PEAK:
            i = j + 1
            continue
        # a line one bar short of the phrase edge covers the whole phrase (one bar in looks random)
        start = a if start - a <= 4 else start
        end = b if b - end <= 4 else end
        if end - start >= 8:
            glow, sung = vocal_bri(start, end, bri("vocal", "vocal", [120], k)[0])
            if sung:
                label, mk = make("vocal", "vocal")
                # own region, not a linked copy: its curve follows this line's own beats
                place(label, start, end, mk(), {"bri": glow}, layer=2,
                      why=f"{why}; vocal line bars {start // 4 + 1}-{end // 4}, the glow follows "
                          f"the voice's loudness ({sung} s sung), dark in the breaths")
        i = j + 1


def follow_sound(key, role, a, b, top, why, col=None):
    """A quiet part with no beat to show: `key`'s still look, its light following how loud the
    music plays (dark when it stops) instead of pulsing on its own. Own region, not a linked
    copy: a copy would stretch the first region's curve over this one's music."""
    label, mk = make(key, role, col=col)
    auto = {"bri": vocal_bri(a, b, top, "still")[0]}
    size = LEAD_PLAYS and size_curve(key, role, a, b, "lead")
    if size:
        auto["ix"] = size
    place(label, a, b, mk(), auto,
          why=f"{why}; a still look, its light following how loud the music plays"
              + (", its size following the lead melody" if size else ""))


def still_curve():
    """The music bed's loudness, but a steady dim light in the bars where only drums, bass or a voice
    play: black only in real silence."""
    step, level = FACTS["sound"]["stepMs"], list(FACTS["sound"]["level"])
    for x in range(0, N - 1, 4):
        y = min(N - 1, x + 4)
        plays = max(mean(stem, x, y) for stem in (DRUMS, BASS, VOX))
        span = range(math.ceil(BEAT[x] / step), min(len(level), math.ceil(BEAT[y] / step)))
        if plays >= 0.4 and span and sum(level[i] for i in span) / len(span) < 0.1:
            for i in span:
                level[i] = max(level[i], DIM_DRUMS * plays)
    return {"stepMs": step, "level": level}


FACTS["still"] = still_curve()


def vocal_bri(a, b, on, curve="voice"):
    """Brightness keyframes over beats [a, b), following how loud the voice sings (music_facts
    voice_curve; `curve` "sound": the music bed, "still": see still_curve): up exactly when it comes in, dark in the
    breaths. Also the seconds sung."""
    s0, s1 = beat_ms(a), beat_ms(b)
    step, level = FACTS[curve]["stepMs"], FACTS[curve]["level"]
    at = lambda ms: level[min(len(level) - 1, round(ms / step))]
    inside = range(math.floor(s0 / step) + 1, math.ceil(s1 / step))
    pts = [(0, at(s0))] + [(i * step - s0, at(i * step)) for i in inside] + [(s1 - s0, at(s1))]
    # the tail of a line sung before the region would only blink at its start
    dark = next((i for i, (_, v) in enumerate(pts) if v == 0), len(pts))
    if curve == "voice" and dark < len(pts) and pts[dark][0] <= beat_ms(a + 1) - s0:
        pts[:dark] = [(t, 0) for t, _ in pts[:dark]]
    sung = sum(v > 0 for _, v in pts) * step / 1000
    return [kf(t, round(v * on)) for t, v in simplify(pts, 0.12)], round(sung)


def groove_class(x, y):
    if mean(BASS, x, y) > 0.5:
        return "motion", "bass in: a beat-locked pattern with motion"
    if mean(OTHER, x, y) > 0.6 and mean(DRUMS, x, y) < 0.6:
        return "flow", "synth-led: slow and flowing"
    if mean(KICK, x, y) < 0.4:
        return "flow", "no steady kick: slow and flowing"
    return "pulse", "kick alone: a restrained beat pulse"


def groove(s, base):
    """Follows what plays, one base look for the part: arrange() cut it. On top, where the lead plays a riff, an
    accent look flashing softly on its notes; a shimmer where the hats run. The intro is one
    look alone, the song's own, getting brighter over all of it (the DJ, 2026-12-28)."""
    intro = any(s is x for x in INTRO)  # one rekordbox names later in the song is a groove
    spans = pieces(s)
    if intro:
        a, b = INTRO[0]["a"], INTRO[-1]["b"]
        role, what = groove_class(a, b)
        # the DJ's 120 at its end, more for a look that gives little light: Bump kept 16 bars of
        # 239044968's kick at 0-6 %. From half of it: out of the dark it was too pale (249627288)
        top = max(120, bri("intro", role, [255], INTRO_TOP / LIGHT[role])[0])
        # fewer looks suit an intro than there are songs: every other song with this one runs it the
        # other way, or with its colors swapped where it can't
        turn = {}
        if OPENED.get(pick("intro", role), 0) % 2:
            turn = {"dir": -1} if can_turn("intro", role) else {"col": answer(role)}
        for pa, pb in spans:
            label, mk = make("intro", role, **turn)
            place(label, pa, pb, mk(), {"bri": ramp(pa, pb, a, b, round(top / 2), top)},
                  why=f"{base}: {what}; the intro is one look of the song's own, rising over all of it")
        # what sounds like the intro after it goes on with its look (own_look)
        key = f"groove_{role}_0"
        picked[key] = picked["intro"]
        if "intro" in period_of:
            period_of[key] = period_of["intro"]
        stays.update(key=key, end=b, beats=0, part=(a, b), other=False)
        grooved.update(key=key, end=b, answer="col" in turn)
        shown.update({x["a"]: (key, role, "col" in turn) for x in INTRO})
        return
    like = twin_look(s)
    for x, y in spans:
        role, what = (like[1], "what its twin plays") if like else groove_class(x, y)
        key = own_look(f"groove_{role}_0", x, y, (s["a"], body(s)), like and like[0])
        # the DJ's kick pulse (song 236069467): the bars narrow a little
        bars = role == "pulse" and pick(key, role).startswith("Fest Bars Pulse")
        lo, hi = bri(key, role, [150, 210])

        def auto(L, bars=bars, lo=lo, hi=hi):
            return {"bri": [kf(0, lo), kf(L, hi)]} | ({"ix": [kf(0, 120), kf(L, 105)]} if bars else {})
        why = f"{base}: {what}"
        # every other groove in a row answers: the same look, its colors swapped
        turn = not grooved["answer"] if key == grooved["key"] and x - grooved["end"] <= 4 else bool(like and like[2])
        shown.setdefault(s["a"], (key, role, turn))
        grooved.update(end=y, answer=turn, key=key)
        col = answer(role) if turn else None
        why += ", the answer: the same look, colors swapped" if turn else ""
        if role == "flow" and "sound" in FACTS:
            follow_sound(key, role, x, y, hi, why, col)
            continue
        # its own region, a copy would stretch another part's music over this one
        if role == "motion":
            led = leader(x, y)
            if size := size_curve(key, role, x, y, led):
                label, mk = make(key, role, col=col)
                place(label, x, y, mk(), auto(beat_ms(y) - beat_ms(x)) | {"ix": size},
                      why=f"{why}, its size following {FOLLOWS[led]}")
                continue
            if count := count_curve(key, role, x, y, led):
                label, mk = make(key, role, col=col)
                place(label, x, y, mk(), auto(beat_ms(y) - beat_ms(x)) | {"c3": count},
                      why=f"{why}, as many shapes as the riff has notes in a bar")
                continue
        use(key, role, x, y, auto, why=why, at="_b" * turn, col=col)
    # soft, on top of a moving look; under a steady kick too (208483693 sang 15 bars without a light)
    vocal_overlay(s["a"], body(s), base, 0.5)
    for pa, pb in spans:
        if s.get("extra") in HITS_OF:  # put on top after this
            break
        if LEAD_PLAYS and riff("groove_accent", "accent", pa, pb, "lead", bri("groove_accent", "accent", [150])[0],
                               base + ": the lead's riff", decay=1):
            continue
        high = mean(HAT, pa, pb)
        if high > 0.6:
            use("hats", "hats", pa, pb, layer=2, bri=bri("hats", "hats", [160])[0],
                why=f"{base}: a hat between {high * 100:.0f}% of the beats")


broke = {"end": -9, "answer": False, "key": None}  # the last part on the break's look
grooved = {"key": None, "end": -9, "answer": False}  # the same for the grooves
beating = {"end": -9, "answer": False}  # and on the heartbeat


def breakdown(s, base):
    """A part of a breakdown where drums and bass both play beats like a heart (nothing on top); any
    other is a calm break with the vocal glow. One look for the part: arrange() cut it."""
    like = twin_look(s)
    for x, y in pieces(s):
        # a single heartbeat bar looks randomly placed: under 2 bars it stays break
        beats = mean(DRUMS, x, y) > 0.6 and mean(BASS, x, y) > 0.5 and mean(KICK, x, y) >= 0.5
        if y - x >= 8 and (like[1] == "heartbeat" if like else beats):
            turn = not beating["answer"] if x - beating["end"] <= 4 else bool(like and like[2])
            shown.setdefault(s["a"], ("heartbeat", "heartbeat", turn))
            beating.update(end=y, answer=turn)
            half = slow(x, y)
            use("heartbeat", "heartbeat", x, y, at="_b" * turn + "_half" * half, period=1 + half,
                col=[A, K, K] if turn else None,
                why=base + f": drums and bass in the breakdown (drums {mean(DRUMS, x, y):.2f}, "
                           f"bass {mean(BASS, x, y):.2f}): a heartbeat on the beat, nothing on top")
            continue
        if "sound" not in FACTS:
            top, low, end = bri("break", "break", [255, 110, 150])
            use("break", "break", x, y,
                lambda L, n=y - x: {"bri": [kf(0, top), kf(L / max(1, n / 4), low, -0.5), kf(L, end)]},
                why=base + ": break, slow and calm")
        elif like[1] == "pulse" if like else (
                mean(KICK, x, y) >= 0.75 and max(mean(BASS, x, y), mean(OTHER, x, y)) < 0.5):
            # the bed is silent: following it left 6 bars of full drums dark (53143857 bar 97)
            key = own_look("groove_pulse_0", x, y, (x, y), like and like[0])
            shown.setdefault(s["a"], (key, "pulse", False))
            lo, hi = bri(key, "pulse", [150, 210])
            use(key, "pulse", x, y, lambda L: {"bri": [kf(0, lo), kf(L, hi)]},
                why=base + ": the kick alone in the breakdown: a restrained beat pulse")
        else:
            # every other part answers: the same break, its colors swapped; so does a break
            # right after another (224261492 stood 40 bars on one, over four phrases)
            # one that sounds clearly different takes another look: on Plasma, which mixes both
            # colors, the swap alone hardly showed (158998567 bar 58)
            key = own_look("break", x, y, (x, y), like and like[0])
            turn = not broke["answer"] if key == broke["key"] and x - broke["end"] <= 4 else bool(like and like[2])
            shown.setdefault(s["a"], (key, "break", turn))
            broke.update(end=y, answer=turn, key=key)
            follow_sound(key, "break", x, y, bri(key, "break", [255, 110, 150])[0],
                         base + ": break" + (", the answer" if turn else ""),
                         answer("break") if turn else None)
        vocal_overlay(x, y, base)


# the drops pick first: a song's first-drop effect is one no other song uses, while one is left
for c in range(len(clusters)):
    first = next((s for s in sections if s.get("cluster") == c), None)
    if first is None:  # its drops all sound like another's
        continue
    span = (first["a"], max(body(first), first["a"] + 4))  # fit to the run's first drop
    role = "drop_half" if slow(first["a"], first["a"] + 8) else "drop_base"
    pick(drop_key(c, role), role)

prev_kind = None
for k, s in enumerate(sections):
    if s["kind"] == "up" and k + 1 < len(sections) and sections[k + 1]["kind"] == "chorus" and s["b"] - s["a"] > 8:
        # the pre-drop fill is the music's own lead-in: rekordbox's fill-in at the build's end
        # (1 to 2 bars), else the last bar
        last = next((f for f in s["fills"] if f[1] == s["b"]), None)
        n = last[1] - last[0] if last and 4 <= last[1] - last[0] <= 8 else 4
        n = s["b"] - (predrop_start(s) or s["b"] - n)
        s["fills"] = [f for f in s["fills"] if f[1] <= s["b"] - n] + [(s["b"] - n, s["b"])]
        s["predrop"] = True
    elif s["kind"] in ("up", "groove", "down", "intro") and k + 1 < len(sections) \
            and sections[k + 1]["kind"] == "chorus" and s["b"] - s["a"] >= 4:
        # every drop gets a lead-in, also straight out of the intro (the DJ, 2026-12-28)
        lead_at = s["b"] - 2
        s["fills"] = [(fa, min(fb, lead_at)) for fa, fb in s["fills"] if fa < lead_at] + [(lead_at, s["b"])]
        s["lead_in"] = True
# a rise of a single beat only blinks: the DJ made 104536927's two beats long. One right before another fill goes
for s in sections:
    fills = sorted(s["fills"])
    for k, (fa, fb) in enumerate(fills):
        if fb - fa == 1 and not silent(fa, fb):
            before = fills[k - 1][1] if k else s["a"] + 2
            s["fills"].remove((fa, fb))
            if fa - 1 >= before and not any(x == fb for x, _ in fills):
                s["fills"].append((fa - 1, fb))
    s["fills"].sort()
for s in sections:
    a, b, kind = s["a"], s["b"], s["kind"]
    like = twin_look(s)
    parts = pieces(s)
    body_end = parts[-1][1] if parts else a
    span = (a, max(body_end, a + 4))  # looks picked ahead of their use fit the section's music
    base = f"rekordbox phrase {s['label']} (bars {a // 4 + 1}-{b // 4})" + "".join(f"; {n}" for n in s["notes"])
    if kind in ("intro", "groove"):
        groove(s, base)
    elif kind == "up":
        build(s, base)
    elif kind == "dip":
        fill(a, b, base, in_drop=True)
    elif kind == "chorus":
        drop(s, base)  # no vocal glow over a drop's first phrase
    elif kind == "down":
        breakdown(s, base)
    elif kind == "outro":
        # the groove fades down to the end, never to a dead last bar; no closing strobe
        # without a drop, what plays: a voice alone ended on a pulsing look
        role = "drop_base" if "drop0_0" in picked else groove_class(a, b)[0]
        key = "drop0_0" if "drop0_0" in picked else own_look(f"groove_{role}_0", a, b, (a, b))
        if like:  # mostly the intro
            key, role = like[:2]
        top, low = bri(key, role, [255, 90], OUTRO / LIGHT[role])
        for i, (x, y) in enumerate(stretches(a, b)):  # one fade over all of them
            turned = i % 2 == 1 and can_turn(key, role)
            label, mk = make(key, role, **({"dir": -1} if turned else {}))
            place(label, x, y, mk(), {"bri": ramp(x, y, a, b, top, low), "col0": ramp(x, y, a, b, M, A)},
                  why=base + ": outro groove fades to the accent color" + (", the other way" if turned else ""))
        prev_kind = kind
        continue
    if kind in SOFT and s.get("extra") in HITS_OF:
        for pa, pb in parts:
            riff("groove_accent", "accent", pa, pb, HITS_OF[s["extra"]], bri("groove_accent", "accent", [150])[0],
                 f"{base}: the {s['extra']} its twin has not", decay=1)
    for fa, fb in s["fills"]:
        if (s.get("predrop") or s.get("lead_in")) and fb == b:
            lead_in(fa, fb, base)
            continue
        fill(fa, fb, f"{base}: rekordbox fill-in at bar {fa // 4 + 1}", in_drop=kind == "chorus")
    prev_kind = kind

# --- doubts: where the analyses disagree, for the DJ to look at first --------------
doubts = [f"arrangement at bar {x // 4 + 1}: {what}, no region starts there" for x, what in unsure]
if abs(FACTS["gridOffsetMs"]) >= 60:
    doubts.append(f"the kicks sit {FACTS['gridOffsetMs']} ms off rekordbox's beat grid: check the grid")
if off_grid:
    doubts.append(f"from bar {off_grid[0] // 4 + 1} the kick runs beside rekordbox's beat grid: check the grid")
bar_ms = (END_MS - BEAT[0]) / max(1, N) * 4
marks = CUES + [x["start"] * 1000 for x in DEEP["allin1"]["segments"]]
for s, prev in zip(sections[1:], sections):
    if s["kind"] != "chorus" or prev["kind"] in ("chorus", "dip"):
        continue
    x = s["a"]
    why = []
    if not any(abs(t - beat_ms(x)) < bar_ms for t in marks):
        why.append("no hot cue or allin1 section starts there")
    if x >= 4 and drop_bar(x - 4):
        why.append("kick and bass play in the bar before too")
    if not (mean(DRUMS, x, x + 4) > 0.92 and mean(BASS, x, x + 4) > 0.89):
        why.append(f"drums {mean(DRUMS, x, x + 4):.2f} and bass {mean(BASS, x, x + 4):.2f} are only just a drop")
    if len(why) >= 2:
        doubts.append(f"drop at bar {x // 4 + 1}: " + ", ".join(why))



def thin_out():
    """At most one look on top of a part's own, "less can be more to the eye" (the DJ, 2026-12-28): the voice, no
    glitter or hats. In a drop only what it adds to the earlier one it sounds like, the voice too."""
    chorus = [(s["a"], s["b"]) for s in sections if s["kind"] == "chorus" and s.get("extra") != "voice"]

    def over(why, spans):
        a, b = why["beats"]
        return any(a < y and b > x for x, y in spans)
    voices = [w["beats"] for w in reasons if w["look"].startswith("Vocal")]
    drop = set()
    for i, w in enumerate(reasons):
        if not w["layer"]:
            continue
        in_drop = over(w, chorus)
        if w["look"].startswith(("Hats", "Glitter")) or w["look"].startswith("Vocal") and in_drop \
                or not w["look"].startswith("Vocal") and not in_drop and over(w, voices):
            drop.add(i)
    parents = {r["parentId"] for i, r in enumerate(regions) if i not in drop and "parentId" in r}
    for i in sorted(drop, reverse=True):
        if regions[i]["id"] not in parents:
            del regions[i], reasons[i]


thin_out()


def join_alike():
    """Neighbours that play the very same look become one region: cut into 2-bar pieces the DJ looked
    for what changed between them (249627288's intro, 2026-12-28). The light stays the same."""
    by_id = {r["id"]: r for r in regions}
    parents = {r["parentId"] for r in regions if "parentId" in r}

    def played(r):
        """Its look and curves, a copy's taken from its original."""
        own = by_id.get(r.get("parentId"), r)
        length = r["endMs"] - r["startMs"]
        curves = own.get("automation", {})
        if own is not r and curves and abs(own["endMs"] - own["startMs"] - length) > 1:
            return None  # cut or held: left as it is
        return own["label"], own["effect"], curves

    gone = set()
    last = {}
    for i in sorted(range(len(regions)), key=lambda i: regions[i]["startMs"]):
        r = regions[i]
        layer = r.get("layer", 0)
        j = last.get(layer)
        last[layer] = i
        if j is None:
            continue
        q = regions[j]
        a, b = played(q), played(r)
        if not a or not b or abs(q["endMs"] - r["startMs"]) > 0.01 or a[:2] != b[:2] \
                or a[2].keys() != b[2].keys() or "periodFit" in a[1] or r["id"] in parents:
            continue
        if a[2]:  # its own region: a copy's curves are its original's
            shift = r["startMs"] - q["startMs"]
            q.pop("parentId", None)
            q.update(label=a[0], effect=a[1], automation={
                # a copy may be up to 1 ms shorter than its original: no point after the next one's first
                k: [dict(p, t=min(p["t"], round(shift, 3))) for p in keys]
                   + [dict(p, t=round(p["t"] + shift, 3)) for p in b[2][k]
                      if p["t"] > 0 or p["v"] != keys[-1]["v"]] for k, keys in a[2].items()})
        q["endMs"] = r["endMs"]
        why = reasons[j]
        why.update(beats=[why["beats"][0], reasons[i]["beats"][1]], bars=[why["bars"][0], reasons[i]["bars"][1]])
        why["why"] = why["why"].split("; the same look goes on")[0] + f"; the same look goes on to bar {why['bars'][1]}"
        gone.add(i)
        last[layer] = j
    for i in sorted(gone, reverse=True):
        del regions[i], reasons[i]


join_alike()


def end_with_sound():
    """The music stops before its beat grid does (27 of 199 songs, up to 17 s), or rings out for a bar or two:
    the light fades from the last beat that plays to the last sound and stays dark then. Drop looks ran on over
    both. Awaiting the DJ's verdict."""
    loud = [max(x[i] for x in (DRUMS, BASS, VOX, OTHER)) for i in range(N)]
    last = lambda least: max((i + 1 for i in range(N) if loud[i] >= least), default=N)
    # what is left under 0.15 is an echo, unless it goes on for long
    over = last(0.15) if last(0.05) - last(0.15) <= 8 else last(0.05)
    fades = last(0.6)
    if over - fades > 8:  # a quiet ending is not cut short: over its last bar at most
        fades = next((i + 1 for i in range(over - 3, max(-1, over - 6), -1) if loud[i] >= 0.3), max(0, over - 4))
    if over >= N - 1 and over - fades < 2:
        return
    if sections[-1]["kind"] == "outro":  # the outro is the fade itself: the look before it does not ring out over it
        fades = max(fades, sections[-1]["a"] + 1)
    fades = min(fades, over - 1)
    begin, end = beat_ms(fades), beat_ms(over)
    by_id = {r["id"]: r for r in regions}
    for i in reversed(range(len(regions))):
        r = regions[i]
        if r["startMs"] >= begin - 1:
            del regions[i], reasons[i]
            continue
        if r["endMs"] <= begin + 1:
            continue
        own = by_id.get(r.pop("parentId", None), r)
        r.update(label=own["label"], effect=own["effect"])
        length, at = end - r["startMs"], begin - r["startMs"]
        curves = {k: until(keys, length, k in ("c3", "period")) for k, keys in own.get("automation", {}).items()}
        bri = curves.get("bri") or [kf(0, r["effect"].get("bri", 255))]
        curves["bri"] = until(bri, at) + [kf(length, 0)]
        r.update(automation=curves, endMs=round(end, 3))
        if "periodFit" in r["effect"]:
            r["effect"] = dict(r["effect"], period=(over - reasons[i]["beats"][0]) / r["effect"]["periodFit"])
        reasons[i]["beats"][1], reasons[i]["bars"][1] = over, (over - 1) // 4 + 1
        reasons[i]["why"] += "; the song is over: out with its last sound"


end_with_sound()
design = {"mood": MOOD, "energy": round(ENERGY, 3), "effects": picked,
          "settings": {f"{r} {n}": f for (r, n), f in settings_of.items() if n in taken and f}}
json.dump({"songId": SONG["id"], "palette": [M, A], "regions": regions, "reasons": reasons, "design": design,
           "doubts": doubts},
          open(OUT, "w"))
own = sum(1 for r in regions if "parentId" not in r)
print(f"{len(regions)} regions, {own} looks, {len(regions) - own} linked copies; mood {MOOD}, "
      f"energy {ENERGY:.2f}, palette {M} {A}")
for r in reasons:
    print(f"bars {r['bars'][0]:3}-{r['bars'][1]:3} L{r['layer']} {r['look']:<13} {r['why']}")
for d in doubts:
    print(f"DOUBT {d}")
