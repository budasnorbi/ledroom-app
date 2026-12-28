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


def choose(pool, used, taken, seed, taste={}, recent={}):
    """The best of ranked(...)."""
    order = ranked(pool, used, taken, seed, taste, recent)
    return order[0] if order else None


def ranked(pool, used, taken, seed, taste={}, recent={}):
    """The pool's effects, best first: the one whose family (its variants look alike) the fewest of the last
    generated songs use (`recent`: a playlist's batch), then the fewest other songs (the DJ's
    taste counts for or against it like as many songs), not yet taken in this show if one is
    left, a family not yet in it first; the song's seed rotates the pool, so equals differ
    from song to song."""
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
    # sorted keeps the first of equals
    return sorted(free, key=lambda n: (near.get(fx_family(n), 0), recent.get(n, 0), used.get(n, 0) - taste.get(n, 0)))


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


def drop_like(kick, drums, bass, a, b):
    """Kick and bass both in over beats a to b: what makes a drop. Loud drums without kicks (a
    roll) are none. Not softer than this: at 0.82 and 0.8 the build the DJ corrected in
    236069467 (bars 9-16) reads as a drop again."""
    return sum(kick[a:b]) * 2 >= b - a and mean(drums, a, b) > 0.88 and mean(bass, a, b) > 0.85


def drop_starts(kick, drums, bass, x):
    """A drop can start at beat x: its first bar is drop-like, or has the kick and its first 4
    bars are together. One weaker first bar made drops start late or go missing: at the hot cues
    of the DJ's 750 songs (669 with drums and bass estimated from the full mix) this finds 80 %
    of the drops instead of 74 %, and takes 3.4 % of the breaks and builds for one, not 3.2 %."""
    return drop_like(kick, drums, bass, x, x + 4) or (
        sum(kick[x:x + 4]) >= 2 and drop_like(kick, drums, bass, x, x + 16))


if sys.argv[1:] == ["--selfcheck"]:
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
    assert all(not any(w in choose(p, {}, set(), s) for w in NO_GO) for s in range(9))
    assert choose(["Fest A", "Fest C"], {}, set(), 0, {"Fest A": -1}) == "Fest C"  # the DJ removed A
    assert choose(["Fest Strobe"], {}, set(), 0) is None
    # fit scoring's measure: light on every kick fits, light between them does not
    kick = [1, 0, 0, 0] * 4
    assert pearson([1, 0.2, 0.1, 0.1] * 4, kick) > 0.9
    assert pearson([0.1, 0.1, 1, 0.1] * 4, kick) < 0
    assert pearson([0.5] * 16, kick) is None
    # a batch: the song before used the library's rarest effect, so the next one takes another
    assert choose(["Fest A", "Fest C"], {"Fest A": 1, "Fest C": 9}, set(), 0, {}, {"Fest A": 1}) == "Fest C"
    # a variant of an effect the song before used counts as that effect
    assert choose(["Fest Bars Sway In", "Fest Dots Orbit"], {"Fest Dots Orbit": 5}, set(), 0, {},
                  {"Fest Bars Sway Out Hue": 1}) == "Fest Dots Orbit"
    assert choose(["Fest Bars Sway In", "Fest Dots Orbit"], {}, {"Fest Bars Sway Out"}, 0) == "Fest Dots Orbit"
    assert choose(["Beat Theater", "Beat Rainbow"], {}, set(), 0) is None
    ramp = [(0, 0), (1, 0), (2, 0), (3, 1), (4, 1), (5, 1.05), (6, 1)]
    assert simplify(ramp, 0.1) == [(0, 0), (2, 0), (3, 1), (6, 1)]
    kicks, loud = [1.0] * 32, [0.98] * 32
    soft_bar = [0.8] * 4 + [0.95] * 28  # the bass comes in a little soft, then full
    assert not drop_like(kicks, loud, soft_bar, 0, 4) and drop_starts(kicks, loud, soft_bar, 0)
    assert not drop_starts(kicks, loud, [0.81] * 32, 0)  # the DJ's build in 236069467
    assert not drop_starts([0.0] * 4 + kicks[4:], loud, loud, 0)  # no kick yet: a bar later
    assert drop_starts([0.0] * 4 + kicks[4:], loud, loud, 4)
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
                and mean(DRUMS, x, x + 16) > 0.88 and mean(BASS, x, x + 16) > bass and mean(VOX, x, x + 16) < voice:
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
    """Where the song stands among the library's, 0 (calmest) to 1, over all measures."""
    ranks = []
    for k, v in own.items():
        others = [song[k] for song in library if k in song]
        ranks.append(sum((o < v) + (o == v) / 2 for o in others) / len(others) if others else 0.5)
    return sum(ranks) / len(ranks)


# the ranks' means crowd around the middle: ranked once more, a third of the songs per family
SONGS = list(LIBRARY.values())
MEANS = [energy_rank(song, SONGS) for song in SONGS]
OWN = energy_rank(FACTS["energy"], SONGS)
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
        first = next((x for x in range(a, body_end - 3, 4) if drop_bar(x) or drop_starts(KICK, DRUMS, BASS, x)), None)
        if first is None:
            s["kind"] = "up"
            s["notes"].append(f"rekordbox Chorus at bar {a // 4 + 1} without kick and bass together: still building")
        elif first > a:
            lead = dict(kind="up", a=a, b=first, label=p["label"], fills=[], notes=[
                f"rekordbox Chorus, but kick and bass come in only at bar {first // 4 + 1}: build until then"])
            if first - a == 4 and prev_kind == "chorus":
                lead.update(kind="dip", notes=["one bar without the full drop between two drops"])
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
    if not rest and (s["kind"] != "up" or s["b"] - s["a"] < LONG + 4):  # a slipped grid makes 16 bars a beat longer
        split.append(s)
        continue
    x = s["b"] if rest else cut_at(s["a"], s["b"], max(s["a"] + 16, s["b"] - LONG), s["b"] - 16)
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
        and (mean(DRUMS, fa, fb) <= 0.88 or mean(BASS, fa, fb) < 0.5)


def leaves(b):
    """Kick and bass are out for the bar before beat b."""
    return sum(KICK[b - 4:b]) <= 1 and mean(BASS, b - 4, b) < 0.6


# Fill-ins, corrected by the DJ's edits:
for s in sections:
    if s["kind"] == "chorus":
        # a fill where the drums keep going is no break in the drop: the drop runs through it
        s["fills"] = [f for f in s["fills"] if silent(*f) or mean(DRUMS, *f) <= 0.88]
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
# land on the riff's own notes, movement turns with the melody, builds grow with what rises.
HITS = {k: FACTS["hits"].get(k) or FACTS["hits"]["kick"] for k in ("kick", "hat", "bass", "lead")}
MELODY = FACTS.get("melody") or [None] * N
OFFSET = max(-60, min(60, FACTS["gridOffsetMs"]))  # the hits sit this far after the grid
LEAD_PLAYS = FACTS["stemDb"].get("other", 0) > -20  # not only bleed from the other stems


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


def accents(a, b, src, per_bar=2):
    """The sixteenths of [a, b) where `src`'s riff has its accents: the slots strongest across
    the motif's repeats (so the light keeps the riff's shape), at most `per_bar` a bar and half
    a beat apart (calm, never a strobe), fired only where the note really plays."""
    n = 16 * motif(a, b)
    reps = range(4 * a, 4 * b, n)
    tmpl = [sum(hit(src, r + k) for r in reps) / len(reps) for k in range(n)]
    chosen = []
    for k in sorted(range(n), key=lambda k: -tmpl[k]):
        if tmpl[k] < 0.45 or len(chosen) >= per_bar * n // 16:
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


def melody_dir(a, b):
    """Direction keyframes over [a, b) on the half bars: forward while the lead climbs,
    backward while it falls, held while it stays. None when the lead plays too little there or
    never turns."""
    if sum(MELODY[i] is not None for i in range(a, b)) * 2 < b - a:
        return None
    s0, keys, d = beat_ms(a), [], 1
    for i in range(a, b - 2, 2):
        m0 = next((MELODY[j] for j in range(i, max(a, i - 4) - 1, -1) if MELODY[j] is not None), None)
        m1 = next((MELODY[j] for j in range(i + 2, min(b, i + 6)) if MELODY[j] is not None), None)
        if m0 is None or m1 is None:
            continue
        nd = 1 if m1 > m0 + 0.06 else -1 if m1 < m0 - 0.06 else d
        t = beat_ms(i) - s0
        if not keys:
            keys.append(kf(0, nd))
        elif nd != d:
            keys += [kf(max(keys[-1]["t"] + 1, t - 1), d), kf(t, nd)]  # at once: a ramp loses phase
        d = nd
    return keys if len(keys) > 2 else None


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
    # something growing from empty to full over the build, its opening slider (OPENS) automated:
    # Level, Width (Ends close in, Center Burst rings up to a solid fill) or Stripes' Duty. No Pulse
    # Wave: fully open it gives 20 % light, the others 50-80 % (111332310 bars 49-55 never rose)
    "build": (pool("", "Fest Meter", "Fest Spotlight", "Fest Ends", "Fest Center Burst", "Fest Stripes"),
              1, "A", "Build"),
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
    "fillup": (pool("", "Fest Fill Up", "Fest Ramp", "Fest Shake Fill", "Fest Comet"), None, "A",
               "Fill"),
    # no Comet or Meteor: at half the light a drop still full of drums went nearly dark (27108009, bar 97)
    "rise": (pool("", "Fest Fill Up", "Fest Ramp"), 8, "W", "Rise"),
    "break": (OPEN, 8, "MA", "Break"),
    "heartbeat": (pool("", "Fest Heartbeat"), 1, "M", "Heartbeat"),  # the DJ's own pick, not rotated
    # the riff's accents: a plain color whose brightness curve carries the notes
    "hit": (["Solid"], None, "W", "Hit"),
    "vocal": (OPEN, 4, "AM", "Vocal"),
}
# role-specific settings that make an effect fit its job
TUNE = {"Fest Meter": dict(c1=40, c2=120), "Fest Spotlight": dict(c3=16), "Fest Sparkle Base": dict(c2=0)}

# the slider that opens a build's look, else ix. More stripes are not more light: half lit from the first
# beat (142671348 bars 60-66), so they get thicker
OPENS = {"Fest Stripes": "c1"}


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
picked, taken = {}, set()


def fill_setting(name):
    """The mildest setting that gives a drop's down bar light to fade from: Ripple's 1 % read as
    the hard black the DJ never wants there. None when the effect has none."""
    return next((n for n, p in PROFILES.get(name, {}).items() if n not in ONE_JOB and p["light"] >= FILL_LIGHT), None)


def role_setting(role, name):
    """The slider setting that gives `role` its light with this effect, None if it can't."""
    if role == "drop_fill" and name in PROFILES:
        return "stock" if fill_setting(name) else None
    if role not in LIGHT or name not in PROFILES or tune(role, name):
        return "stock"
    if role in BEAT_ROLES and "Swell" in name:
        return None
    # Swing with a Fade envelope peaks between the beats in the song's colors though its white
    # profile peaks on them (the timing check: 57081165, 39226353, 49043902, 265787543)
    if role in BEAT_ROLES and re.search(r"\bSwing\b.*\bFade\b", name):
        return None
    if role == "pulse" and re.match(r"Fest (Bars|Dots) Pulse", name):
        p = PROFILES[name]["tuned"]
        return "tuned" if max(p["motion"], p["depth"]) >= ALIVE else None
    found = setting(PROFILES[name], LIGHT[role] * (LAST_DROP if role.startswith("drop") else 1))
    if not found:
        return None
    p = PROFILES[name][found]
    pulses, peak = pulsing(name, found)
    moves = p["motion"] >= ALIVE
    # a look that pulses must peak on the beat, as the Swell rule says, within one frame of the
    # timing check (1/12 beat) at the role's own period (Laser peaks at 0.6 of its cycle: 19
    # looks between the beats on 39226353)
    if role in BEAT_ROLES and pulses and min(peak, 1 - peak) * ROLES[role][1] > 1 / 12:
        return None
    # quiet parts show what plays, never a pulse of their own (no Fade or Swell variant even
    # where a milder setting hides it); the vocal glow is soft: slow breathing, little motion
    # Nor beat-locked motion: a jump once a cycle measures as near still (Dots Jump: 0.25)
    if role in ("flow", "break", "vocal") and BEAT_MOTION.search(name):
        return None
    if role in ("flow", "break") and pulses:
        return None
    if role == "vocal" and (p["motion"] > 1 or p["depth"] > 0.4):  # Glow breathes at 0.37
        return None
    if role == "pulse" and not pulses or role in ("motion", "drop_base", "drop_half") and not moves:
        return None
    return found


def strobes(role, name):
    """The look blinks too fast at this role's period. No wider setting instead: there the copies
    merge into one still wall (Dots Swing, 14780634)."""
    p = PROFILES.get(name, {}).get(role_setting(role, name), {})
    return role in LIGHT and p.get("blinks", 0) > MAX_BLINKS * ROLES[role][1]


def stands(role, name):
    """A drop look that reads as a still wall: Glow's faint breath (182477226, 23 bars of plain blue),
    31 beams melted into one (Beams Sweep, 158274133 bar 49). Measured in color: in white they move."""
    p = PROFILES.get(name, {}).get(role_setting(role, name), {})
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


def fit(name, setting_name, period, a, b):
    """Correlation of the look's light with the kick over beats [a, b), None when unknown."""
    prof = PROFILES.get(name, {}).get(setting_name, {})
    if "env" not in prof or b - a < 4:
        return None
    kick = [hit("kick", s) for s in range(4 * a, 4 * b)]
    out = None
    # its light, or for a steady look its movement (on the beat when it steps on the beat); a
    # pulsing one by its light alone: Bars Swing Out Fade Spread steps on the beat but its Fade
    # envelope peaks between them (13 kick pulses off the kick on 57081165)
    curves = (prof["env"],) if pulsing(name, setting_name)[0] else (prof["env"], prof.get("flux"))
    for curve in curves:
        if not curve:
            continue
        n = len(curve)
        # a sixteenth's share of the curve: the frames it spans, averaged
        per = max(1, round(n * 0.25 / period))
        x = [sum(curve[(int(((s - 4 * a) / 4 / period) % 1 * n) + j) % n] for j in range(per)) / per
             for s in range(4 * a, 4 * b)]
        c = pearson(x, kick)
        if c is not None and (out is None or c > out):
            out = c
    return out


def on_beat(name, setting_name, period):
    """A pulsing look's peak lands within 1/12 beat of the beat at this period (role_setting's rule)."""
    pulses, peak = pulsing(name, setting_name)
    return not pulses or min(peak, 1 - peak) * period <= 1 / 12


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
            if not found or not on_beat(name, found, period):
                continue
            f = fit(name, found, period, a, b)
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


SIMILAR = float(os.environ.get("SHOW_GEN_SIMILAR", 0.5))  # profile distance under which two looks look alike


def look_vec(n):
    """A look as its stock profile: light and movement over a cycle, how much it moves and dips."""
    v = PROFILES[n]["stock"]
    return ([x / 2 for x in v.get("env", [0] * 32)] + [x / 2 for x in v.get("flux", [0] * 32)]
            + [min(v["motion"], 4) / 2, v["depth"]])


def look_dist(a, b):
    return math.dist(look_vec(a), look_vec(b))


def alike_seen(n):
    """`n` looks like a look of this show or of the song before."""
    seen = [m for m in taken | set(RECENT_SONGS[0] if RECENT_SONGS else []) if m in PROFILES]
    return n in PROFILES and any(look_dist(n, m) < SIMILAR for m in seen)


def pick(key, role):
    """The effect of `key` (a role in one place: same key, same effect, linked looks)."""
    if key not in picked:
        # a family's variants share the timing a retry found off the beat (Bars Swing Out Fade
        # Spread, then Bars Swing In Fade Mix on 57081165)
        avoid = {fx_family(n) for n in AVOID}
        suited = [n for n in ROLES[role][0] if role_setting(role, n) and fx_family(n) not in avoid]
        recent = recent_now()
        rank = lambda names: ranked(names, USED, taken, SEED + zlib.crc32(key.encode()), TASTE, recent)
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
            order.sort(key=alike_seen)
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
        if ROLES[role][0] is OPEN:  # a main look; the few fills and risers every song shares do not count
            borrowed.update(i for i, names in enumerate(RECENT_SONGS)
                            if fx_family(name) in {fx_family(n) for n in names})
    return picked[key]


def colors(spec):
    c = {"M": M, "A": A, "W": W}
    return [c[spec[0]], K, c[spec[1]] if len(spec) > 1 else K]


def pulsing(name, setting_name):
    """(the look pulses, where in its cycle it peaks). A Fade or Swell variant pulses whatever
    its setting: drawn in white its dense settings hardly dip, but in the song's two colors the
    envelope shows (Beams Swing In Fade Mix, reversed, peaked between the beats on 57081165)."""
    p = PROFILES[name][setting_name]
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
    return name in PROFILES and found in PROFILES[name] and not pulsing(name, found)[0]


def answer(role):
    """`role`'s colors swapped: a look answering its call."""
    c = colors(ROLES[role][2])
    return [c[2] if c[2] != K else (A if c[0] == M else M), K, c[0]]


def make(key, role, col=None, **params):
    """(label, maker) for the effect picked for `key`."""
    name = pick(key, role)
    _, period, spec, label = ROLES[role]
    period = params.pop("period", period_of.get(key, period))
    kw = SETTINGS[role_setting(role, name) or "stock"] | tune(role, name) | params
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


def own_look(key, x, y, part):
    """`key` for beats [x, y) of `part` (a, b), or its other look: where the part before had it and sounds
    clearly different (83114349 bar 9: the kick comes in under the intro's look), and after 32 bars on
    one (193442525 stood 73 bars of break on Plasma)."""
    on = key == stays["key"] and x - stays["end"] <= 4
    if (key, part) not in part_looks:
        new = on and stays["part"] != part and unlike(stays["part"], part)
        part_looks[key, part] = stays["other"] ^ new if on else False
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


def flash(a, b, why, col=None):
    """The DJ's fill where the music runs on: a 2-beat strobe at a quarter beat, faded in
    over the first quarter beat (short strobes are fine, long ones are not)."""
    if "Fest Strobe" not in FX:
        return use("fill", "fillup", a, b, lambda L: {"bri": [kf(0, 120), kf(L, 255)]}, why=why, periodFit=1)
    q = (beat_ms(a + 1) - beat_ms(a)) / 4
    return place("Fill: Strobe", a, b, effect("Fest Strobe", [col or M], 0.25),
                 {"bri": [kf(0, 0), kf(q, 130), kf(beat_ms(b) - beat_ms(a), 130)]}, why=why)


def predrop(a, b, why):
    """The fill before a drop (the DJ's bar 37-38 edit): held in the accent color for half of
    it, then up to full white, and a 2-beat white strobe into the drop. The song's only
    strobes are here: strobe-like looks anywhere else get annoying (the DJ, 2026-12-21)."""
    L = beat_ms(b - 2) - beat_ms(a)
    hold = beat_ms(a + (b - 2 - a) // 2) - beat_ms(a)  # half of it held: the fill is 1 or 2 bars
    use("predrop", "fillup", a, b - 2, lambda _: {"bri": [kf(0, 120), kf(hold, 120), kf(L, 255)],
                                                  "col0": [kf(0, A), kf(hold, A), kf(L, W)]},
        why=why + ": before the drop, held, then up to full white", periodFit=1)
    flash(b - 2, b, why + ": a short white strobe into the drop", col=W)


GLIMMER = 50  # brightness of a stop fill's beats while a synth plays on at its loudest


def fill(a, b, why, in_drop=False):
    """A fill-in over beats [a, b): stop hits when the music stops (in a drop quick
    sparkles in the drop look's colors, fading out over the silent beats), else a
    calm fill-up rise (no strobe: those are kept for the pre-drop)."""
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
        use("fill", "fillup", a, b, lambda L: {"bri": [kf(0, 120), kf(L, 255)]},
            why=why + "; music keeps going: a fill-up rise", periodFit=1)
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
    getting brighter, its color moving to the drop's. A drum roll's own hits flash on top (they
    speed up only as the music does); glitter only when the hats get denser. Before the rise,
    what plays, by the music's own units, held low."""
    parts = pieces(s)
    if not parts:
        return
    a, end = s["a"], parts[-1][1]
    what, rise = rising(a, end)
    if what is None:  # nothing grows: the last 8 bars open up
        rise = max(a, end - 32)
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
        # a single bar of groove before the build looks randomly placed: the build starts there
        if y <= rise or rise - x >= 8:
            for ux, uy, lab in units(x, min(y, rise)):
                role, played = groove_class(ux, uy)
                key = own_look(f"groove_{role}_{0 if lab < 2 else lab}", ux, uy, (a, end))
                lo, hi = bri(key, role, [90, 140], 0.7)
                use(key, role, ux, uy, lambda L, lo=lo, hi=hi: {"bri": [kf(0, lo), kf(L, hi)]},
                    at="_low" + ("_b" if lab == 1 else ""), col=answer(role) if lab == 1 else None,
                    why=base + f": build, before it rises: {played} (pattern {'ABC'[lab]})")
        if y <= rise:
            continue
        sx = rise if rise - x >= 8 else x
        label, mk = make("build", "build")
        opening = ramp(sx, y, rise, end, 10, 255)
        grower = pick("build", "build")
        full = PROFILES.get(grower, {}).get("open", {}).get("light", 0)
        top = 255 * min(1, BUILD_TOP / full if full else 1) * BUILD
        # opens as far as the riser has swelled; Stripes always from nearly dark to full (the DJ, 2026-12-28):
        # with a loud riser they stood thick from the first beat and flickered between the beats
        if swells and grower not in OPENS:
            opening = [kf(p["t"], 10 + round(p["v"] * 245 / 255)) for p in vocal_bri(sx, y, 255, "sound")[0]]
        place(label, sx, y, mk(), {OPENS.get(grower, "ix"): opening,
                                   "bri": out(ramp(sx, y, rise, end, round(110 * BUILD), round(top)), sx, y),
                                   "col0": ramp(sx, y, rise, end, A, M)},
              why=base + f": build from bar {rise // 4 + 1}, where {grows}: opening to full by the drop")
        if what == "drums":
            # no hits in the pull-back: dark after the last one before it
            stop = back[0] if back and y >= end and y - sx >= 4 else y
            slots = [q for q in range(4 * sx, 4 * stop) if max(hit("kick", q), hit("hat", q)) >= 0.5]
            keys = spikes(sx, y, slots, lambda q: 60 + round(140 * (q - 4 * rise) / max(1, 4 * (end - rise))))
            if keys:
                label, mk = make("hit", "hit", col=[W, K, K])
                place(label, sx, y, mk(), {"bri": keys}, layer=1,
                      why=base + ": the roll's own hits flash, brighter towards the drop")
    # before the glitter: the voice matters more when only one layer is left
    # and soft, on top of an opening look: the drop must stay the brighter one
    vocal_overlay(a, end, base, 0.5)
    hats = [sum(hit("hat", 4 * i + j) for j in range(4)) for i in range(N)]
    if mean(hats, end - 8, end) > mean(hats, a, a + 8) + 0.5:
        for x, y in (r for part in parts for r in open_runs(*part)):
            label, mk = make("build_top", "build_top")
            place(label, x, y, mk(), {"ix": ramp(x, y, a, end, 0, 170), "bri": out(ramp(x, y, a, end, 40, 210), x, y)},
                  layer=2, why=base + ": the hats get denser: glitter getting denser too")


def riff(key, role, a, b, src, top, why, layer=1, col=None, decay=0.5, per_bar=2, lands=False):
    """`key`'s look on `layer` over [a, b), its brightness flashing on `src`'s accents (the
    riff's shape). Own region: its curve follows these notes. False when the riff has none.
    `lands`: a drop starts here, a flash on its first beat whatever the riff plays."""
    slots = accents(a, b, src, per_bar)
    if lands and 4 * a not in slots:  # a beat apart from the next: with the flash before it no strobe
        b = b if slots else min(b, a + 4)  # no riff: only this one, the layer stays free
        slots = [4 * a] + [q for q in slots if q >= 4 * a + 4]
    keys = spikes(a, b, slots, top, decay)
    if not keys:
        return False
    label, mk = make(key, role, col=col)
    place(label, a, b, mk(), {"bri": keys}, layer=layer,
          why=why + f": flashing on the {src}'s accents (a {motif(a, b)}-bar riff)")
    return True


DROP_HOLD, SUNG_HOLD = 32, LONG  # beats one drop look may run on; longer where a voice carries it
# the drop look on air; "other": the patterns now on their other look
held = {"name": None, "beats": 0, "end": 0, "other": set()}


def on_air(name, x, lead):
    """The drop still shows look `name` at beat x. A down bar does not make it new: Beams Sweep ran 31
    bars around three (162075258 bar 41). Sung drops keep theirs, and so does a look on for only a
    few bars before it (approved: 25433969, bars 53-80)."""
    carries = lead != "vocal" and held["beats"] >= 16
    return name == held["name"] and x - held["end"] < (9 if carries else 4)


def next_drop_look(key, x, coming, lead):
    """`key`, or its other look when that one has carried the drop long enough: 58 of the
    batch's 207 drop runs ran 16 to 32 bars on one effect (117927501), and the DJ's own drop
    (236069467) changes every 8 bars. Sung ones hold for 16: approved in 25433969, bars 65-80."""
    now = picked.get(key + ("_other" if key in held["other"] else ""))
    if on_air(now, x, lead) and held["beats"] + min(32, coming) > (SUNG_HOLD if lead == "vocal" else DROP_HOLD):
        held["other"] ^= {key}


def drop_key(c, role, lab=0):
    """The look of drop sound `c` for a pattern: B answers A with A's look, not a new one."""
    return f"drop{c}_{'half_' if role == 'drop_half' else ''}{0 if lab < 2 else lab}"


def drop(s, base):
    """A drop by its own music: its units (the motif, 2 to 8 bars) each take the look of their
    pattern (alike units the same look, the direction flipped when one repeats), the
    movement turning with the melody where the lead carries it, and over it white flashes on
    the accents of what leads (lead, bass, or the kick under a voice). A phrase where kick and
    bass ease off rises gently under the voice."""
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
    for pa, pb in pieces(s):
        prev = None
        for x, y, lab in units(pa, pb):
            role = "drop_half" if slow(x, y) else "drop_base"
            key = drop_key(c, role, lab)
            if (x - a) % 32 == 0:
                next_drop_look(key, x, body(s) - x, lead)
            key += "_other" if key in held["other"] else ""
            # backwards only a look that moves without pulsing: a pulse played backwards peaks
            # between the beats (Laser on 39226353)
            turnable = can_turn(key, role)
            rev = lab == prev and turnable
            prev = None if rev else lab  # every other repeat flips
            level = bri(key, role, [255], k)[0]
            before = held["beats"] if on_air(picked[key], x, lead) else 0
            held.update(name=picked[key], beats=before + y - x, end=y)
            turns = melody_dir(x, y) if lead == "lead" and turnable else None
            flip = rev != (lab == 1 and turnable)  # the answer runs the other way; a repeat flips it again
            label, mk = make(key, role, col=answer(role) if lab == 1 else None, bri=level,
                             **({"dir": -1} if flip else {}))
            unit_why = why + f": pattern {'ABC'[lab]} ({(y - x) // 4} bars)" + (
                ", the answer: A's look, colors swapped, the other way" if lab == 1 else "")
            size = size_curve(key, role, x, y, lead, lands=s["run_i"] == 0 and x == a)
            if turns or size:
                auto = {"dir": [kf(p["t"], -p["v"] if flip else p["v"]) for p in turns]} if turns else {}
                place(label, x, y, mk(), auto | ({"ix": size} if size else {}),
                      why=unit_why + (", moving with the melody's line" if turns else "")
                      + (f", its size following {FOLLOWS[lead]}" if size else ""))
            else:
                look(f"{key}{'_b' if lab == 1 else ''}{at}{'_rev' if rev else ''}", x, y, label, mk,
                     why=unit_why + (", reversed: the pattern repeats" if rev else ""))
        half = slow(pa, pb)  # one hit a bar, on its kick
        riff("hit", "hit", pa, pb, "kick" if lead == "vocal" or half else lead, round(150 * k), why, col=[W, K, K],
             per_bar=1 if half else 2, lands=s["run_i"] == 0 and pa == a)
    if lead == "vocal":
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


MELODY_GROOVES = os.environ.get("SHOW_GEN_MELODY", "1") == "1"


def follow_sound(key, role, a, b, top, why, col=None):
    """A quiet part with no beat to show: `key`'s still look, its light following how loud the
    music plays (dark when it stops) instead of pulsing on its own. Own region, not a linked
    copy: a copy would stretch the first region's curve over this one's music."""
    label, mk = make(key, role, col=col)
    auto = {"bri": vocal_bri(a, b, top, "sound")[0]}
    turns = MELODY_GROOVES and LEAD_PLAYS and can_turn(key, role) and melody_dir(a, b)
    if turns:
        auto["dir"] = turns
    size = LEAD_PLAYS and size_curve(key, role, a, b, "lead")
    if size:
        auto["ix"] = size
    place(label, a, b, mk(), auto,
          why=f"{why}; a still look, its light following how loud the music plays"
              + (", moving with the melody's line" if turns else "")
              + (", its size following the lead melody" if size else ""))


def vocal_bri(a, b, on, curve="voice"):
    """Brightness keyframes over beats [a, b), following how loud the voice sings (music_facts
    voice_curve; `curve` "sound": the music bed): up exactly when it comes in, dark in the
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
    """Follows what plays by the music's own units (its motif, 2 to 8 bars): each sound and
    pattern its own base look, alike units the same. On top, where the lead plays a riff, an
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
        return
    for pa, pb in spans:
        for x, y, lab in units(pa, pb):
            role, what = groove_class(x, y)
            key = f"groove_{role}_{0 if lab < 2 else lab}"  # B: A's look answering, colors swapped
            key = own_look(key, x, y, (s["a"], body(s)))
            # the DJ's kick pulse (song 236069467): the bars narrow a little
            bars = role == "pulse" and pick(key, role).startswith("Fest Bars Pulse")

            lo, hi = bri(key, role, [150, 210])

            def auto(L, bars=bars, lo=lo, hi=hi):
                return {"bri": [kf(0, lo), kf(L, hi)]} | ({"ix": [kf(0, 120), kf(L, 105)]} if bars else {})
            why = f"{base}: {what}, pattern {'ABC'[lab]} (bars {x // 4 + 1}-{y // 4})"
            if role == "flow" and "sound" in FACTS:
                follow_sound(key, role, x, y, hi, why)
                continue
            # the wow factor the DJ asked for: movement that follows the melody, here as in the
            # drops; its own region, a copy would stretch another unit's melody over this one
            if MELODY_GROOVES and role == "motion":
                led = leader(x, y)
                turns = led == "lead" and can_turn(key, role) and melody_dir(x, y)
                size = size_curve(key, role, x, y, led)
                if turns or size:
                    label, mk = make(key, role, col=answer(role) if lab == 1 else None)
                    place(label, x, y, mk(), auto(beat_ms(y) - beat_ms(x)) | ({"dir": turns} if turns else {})
                          | ({"ix": size} if size else {}),
                          why=why + (", moving with the melody's line" if turns else "")
                          + (f", its size following {FOLLOWS[led]}" if size else ""))
                    continue
            use(key, role, x, y, auto, why=why + (", the answer: A's look, colors swapped" if lab == 1 else ""),
                at="_b" if lab == 1 else "", col=answer(role) if lab == 1 else None)
    # soft, on top of a moving look; under a steady kick too (208483693 sang 15 bars without a light)
    vocal_overlay(s["a"], body(s), base, 0.5)
    for pa, pb in spans:
        if LEAD_PLAYS and riff("groove_accent", "accent", pa, pb, "lead", bri("groove_accent", "accent", [150])[0],
                               base + ": the lead's riff", decay=1):
            continue
        high = mean(HAT, pa, pb)
        if high > 0.6:
            use("hats", "hats", pa, pb, layer=2, bri=bri("hats", "hats", [160])[0],
                why=f"{base}: a hat between {high * 100:.0f}% of the beats")


broke = {"end": -9, "answer": False, "key": None}  # the last part on the break's look
beating = {"end": -9, "answer": False}  # and on the heartbeat


def breakdown(s, base):
    """Bars of a breakdown where drums and bass both play beat like a heart (nothing on
    top); the rest is a calm break with the vocal glow."""
    for pa, pb in pieces(s):
        runs = []  # [heartbeat, a, b]
        for x in range(pa, pb, 4):
            y = min(pb, x + 4)
            beat = mean(DRUMS, x, y) > 0.6 and mean(BASS, x, y) > 0.5 and mean(KICK, x, y) >= 0.5
            if runs and runs[-1][0] == beat:
                runs[-1][2] = y
            else:
                runs.append([beat, x, y])
        # a single heartbeat bar looks randomly placed: under 2 bars it stays break
        merged = []
        for beat, x, y in runs:
            beat = beat and y - x >= 8
            if merged and merged[-1][0] == beat:
                merged[-1][2] = y
            else:
                merged.append([beat, x, y])
        for beat, x, y in merged:
            if beat:
                for px, py in stretches(x, y):
                    turn = px - beating["end"] <= 4 and not beating["answer"]
                    beating.update(end=py, answer=turn)
                    half = slow(px, py)
                    use("heartbeat", "heartbeat", px, py, at="_b" * turn + "_half" * half, period=1 + half,
                        col=[A, K, K] if turn else None,
                        why=base + f": drums and bass in the breakdown (drums {mean(DRUMS, px, py):.2f}, "
                                   f"bass {mean(BASS, px, py):.2f}): a heartbeat on the beat, nothing on top")
                continue
            top, low, end = bri("break", "break", [255, 110, 150])
            if "sound" in FACTS:
                for px, py in stretches(x, y):
                    if mean(KICK, px, py) >= 0.75 and max(mean(BASS, px, py), mean(OTHER, px, py)) < 0.5:
                        # the bed is silent: following it left 6 bars of full drums dark (53143857 bar 97)
                        key = own_look("groove_pulse_0", px, py, (px, py))
                        lo, hi = bri(key, "pulse", [150, 210])
                        use(key, "pulse", px, py,
                            lambda L, lo=lo, hi=hi: {"bri": [kf(0, lo), kf(L, hi)]},
                            why=base + ": the kick alone in the breakdown: a restrained beat pulse")
                        continue
                    # every other part answers: the same break, its colors swapped; so does a break
                    # right after another (224261492 stood 40 bars on one, over four phrases)
                    # one that sounds clearly different takes another look: on Plasma, which mixes both
                    # colors, the swap alone hardly showed (158998567 bar 58)
                    key = own_look("break", px, py, (px, py))
                    turn = key == broke["key"] and px - broke["end"] <= 4 and not broke["answer"]
                    broke.update(end=py, answer=turn, key=key)
                    follow_sound(key, "break", px, py, bri(key, "break", [255, 110, 150])[0],
                                 base + ": break" + (", the answer" if turn else ""),
                                 answer("break") if turn else None)
            else:
                use("break", "break", x, y,
                    lambda L, n=y - x: {"bri": [kf(0, top), kf(L / max(1, n / 4), low, -0.5), kf(L, end)]},
                    why=base + ": break, slow and calm")
            vocal_overlay(x, y, base)


# the drops pick first: a song's first-drop effect is one no other song uses, while one is left
for c in range(len(clusters)):
    first = next(s for s in sections if s.get("cluster") == c)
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
        s["fills"] = [f for f in s["fills"] if f[1] <= s["b"] - n] + [(s["b"] - n, s["b"])]
        s["predrop"] = True
    elif s["kind"] in ("up", "groove", "down", "intro") and k + 1 < len(sections) \
            and sections[k + 1]["kind"] == "chorus" and s["b"] - s["a"] >= 4:
        # every drop gets its one flash, also straight out of the intro (the DJ, 2026-12-28)
        flash_at = s["b"] - 2
        s["fills"] = [(fa, min(fb, flash_at)) for fa, fb in s["fills"] if fa < flash_at] + [(flash_at, s["b"])]
        s["flash"] = True
for s in sections:
    a, b, kind = s["a"], s["b"], s["kind"]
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
        drop(s, base)  # no vocal glow over a drop's first phrase: the hits carry it
    elif kind == "down":
        breakdown(s, base)
    elif kind == "outro":
        # the groove fades down to the end, never to a dead last bar; no closing strobe
        # without a drop, what plays: a voice alone ended on a pulsing look
        role = "drop_base" if "drop0_0" in picked else groove_class(a, b)[0]
        key = "drop0_0" if "drop0_0" in picked else own_look(f"groove_{role}_0", a, b, (a, b))
        top, low = bri(key, role, [255, 90], OUTRO / LIGHT[role])
        for i, (x, y) in enumerate(stretches(a, b)):  # one fade over all of them
            turned = i % 2 == 1 and can_turn(key, role)
            label, mk = make(key, role, **({"dir": -1} if turned else {}))
            place(label, x, y, mk(), {"bri": ramp(x, y, a, b, top, low), "col0": ramp(x, y, a, b, M, A)},
                  why=base + ": outro groove fades to the accent color" + (", the other way" if turned else ""))
        prev_kind = kind
        continue
    for fa, fb in s["fills"]:
        if s.get("predrop") and fb == b:
            predrop(fa, fb, base)
            continue
        if s.get("flash") and fb == b:
            flash(fa, fb, base + ": a short white strobe into the drop", col=W)
            continue
        fill(fa, fb, f"{base}: rekordbox fill-in at bar {fa // 4 + 1}", in_drop=kind == "chorus")
    prev_kind = kind

# --- doubts: where the analyses disagree, for the DJ to look at first --------------
doubts = []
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
                k: keys + [dict(p, t=round(p["t"] + shift, 3)) for p in b[2][k]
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
design = {"mood": MOOD, "energy": round(ENERGY, 3), "effects": picked}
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
