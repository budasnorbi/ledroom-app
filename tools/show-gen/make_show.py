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
import re
import sys
import uuid
import zlib

# never: the DJ finds strobes disturbing (Flash and Gate looks strobe too)
NO_GO = ("Strobe", "Flash", "Gate", "Stutter", "Blackout", "Negative", "Lightning")


def choose(pool, used, taken, seed, taste={}):
    """The pool's effect the fewest other songs use (the DJ's taste counts for or against it
    like as many songs), not yet taken in this show if one is
    left; the song's seed rotates the pool, so equals differ from song to song."""
    pool = [n for n in pool if not any(w in n for w in NO_GO)]
    if not pool:
        return None
    k = seed % len(pool)
    order = pool[k:] + pool[:k]
    free = [n for n in order if n not in taken] or order
    return min(free, key=lambda n: used.get(n, 0) - taste.get(n, 0))  # min keeps the first of equals


ALIVE = 0.3  # least movement or beat dip (share of the light, per cycle) of a look that is not static


NEAR = 0.65  # an effect that gets this close to its role's light still suits: variety counts too


def setting(variants, target):
    """The mildest slider setting (light.ts VARIANTS, mildest first) of an effect that reaches
    `target` light at full brightness and still moves or pulses, else its brightest one that
    comes near; None when none does."""
    alive = {n: p["light"] for n, p in variants.items()
             if n != "tuned" and max(p["motion"], p["depth"]) >= ALIVE}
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


if sys.argv[1:] == ["--selfcheck"]:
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
    ramp = [(0, 0), (1, 0), (2, 0), (3, 1), (4, 1), (5, 1.05), (6, 1)]
    assert simplify(ramp, 0.1) == [(0, 0), (2, 0), (3, 1), (6, 1)]
    print("selfcheck ok")
    sys.exit(0)

SONG = json.load(open(sys.argv[1]))
DEEP = json.load(open(sys.argv[2]))
CATALOG = json.load(open(sys.argv[3]))
DEVICE = sys.argv[4]
OUT = sys.argv[5]
USED = json.load(open(sys.argv[6])) if len(sys.argv) > 6 else {}
TASTE, USED_COLORS, USED = USED.get("taste", {}), USED.get("palettes", {}), USED.get("effects", {})
LIBRARY = json.load(open(sys.argv[8])) if len(sys.argv) > 8 else {}
PROFILES = json.load(open(sys.argv[7])) if len(sys.argv) > 7 else {}
SEED = zlib.crc32(str(SONG["id"]).encode())

FX = CATALOG["effects"]
BEAT = [b["ms"] for b in SONG["beats"]]
N = len(BEAT)
END_MS = SONG["decodedS"] * 1000
GAPS = {i for i, g in enumerate(SONG["structure"]["gap"]) if g}
LOW, MID, HIGH = (DEEP["bands"][k] for k in ("low", "mid", "high"))
STEMS = DEEP.get("stems") or {}
VOX = STEMS.get("vocals") or [0.0] * N
BASS = STEMS.get("bass") or LOW
CUES = sorted(c["InMsec"] for c in SONG.get("cues") or [] if c["Kind"] > 0)
DRUMS = STEMS.get("drums") or LOW
OTHER = STEMS.get("other") or MID
FACTS = DEEP["facts"]  # music_facts.py
if FACTS["stemDb"]["vocals"] < -25:  # only what leaks in from the other stems: nobody sings
    VOX = [0.0] * N
# per beat: the kick lands on it, a hat between it and the next
KICK = [float(FACTS["hits"]["kick"][4 * i] > 0.4) for i in range(N)]
HAT = [float(FACTS["hits"]["hat"][4 * i + 2] > 0.4) for i in range(N)]


def mean(xs, a, b):
    seg = xs[a:b]
    return sum(seg) / len(seg) if seg else 0.0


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
    return BEAT[i] if i < N else END_MS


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
    layer, a = lane
    spans.append((layer, a, b))
    s, e = beat_ms(a), beat_ms(b)
    r = dict(id=str(uuid.uuid4()), songId=SONG["id"], startMs=round(s, 3), endMs=round(e, 3),
             deviceId=DEVICE, segId=0, allStrips=True, allSegments=True)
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


def look(key, a, b, label, make, automation=None, layer=0, why=""):
    """First use makes the look; later uses are linked copies (curves stretch to fit)."""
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
           for p in SONG["phrases"]["phrases"]]
# rekordbox sometimes splits a section into a 1-bar phrase (a fill of its own): merge it back
merged = []
for p in phrases:
    if merged and p["b"] - p["a"] <= 4 and p["kind"] in ("down", merged[-1]["kind"]):
        merged[-1]["b"] = p["b"]
        merged[-1]["fill"] = p["a"]  # the short phrase is the bigger section's fill
        continue
    merged.append(p)
phrases = merged


def drop_bar(x):
    """Kick and bass both in: a bar of a drop. rekordbox's Chorus can start before them. Loud
    drums without kicks (a roll) are none. Not softer than this: at 0.82 and 0.8 the build
    the DJ corrected in 236069467 (bars 9-16) reads as a drop again."""
    return sum(KICK[x:x + 4]) >= 2 and mean(DRUMS, x, x + 4) > 0.88 and mean(BASS, x, x + 4) > 0.85


# Sections: rekordbox's phrases corrected by the stems. kind: intro, groove (an Up that
# keeps the intro's groove), up (a build), chorus (a drop), dip (one bar out between
# drops), down, outro. fills = rekordbox's fill-ins [(a, b)] inside the section.
sections = []


def add(s):
    prev = sections[-1] if sections else None
    if prev and s["kind"] == "up" == prev["kind"]:  # one build, however rekordbox cut it
        prev["b"] = s["b"]
        prev["fills"] += s["fills"]
        prev["notes"] += s["notes"]
        return
    sections.append(s)


for p in phrases:
    a, b = p["a"], p["b"]
    body_end = p["fill"] if p["fill"] is not None else b
    kind = "up" if p["kind"] in ("verse", "bridge") else p["kind"]
    notes = []
    prev_kind = sections[-1]["kind"] if sections else None
    bars = range(a, body_end - 3, 4)
    if kind == "up" and prev_kind == "chorus" and bars and sum(drop_bar(x) for x in bars) * 2 > len(bars):
        kind = "chorus"  # a mash-up's "Verse" after a drop, with kick and bass in, is still the drop
        notes.append("rekordbox calls it Up but kick and bass run on: the drop goes on")
    s = dict(kind=kind, a=a, b=b, label=p["label"], fills=[(p["fill"], b)] if p["fill"] is not None else [],
             notes=notes)
    low = mean(LOW, a, body_end)
    if kind == "up" and low > 0.75 and (prev_kind in ("intro", "groove") or mean(BASS, a, body_end) < 0.5):
        s["kind"] = "groove"  # a steady kick without the build's rise (a verse without bass too)
        s["notes"].append(f"rekordbox calls it Up but the kick runs steady (low {low:.2f})")
    elif kind == "chorus":
        first = next((x for x in range(a, body_end - 3, 4) if drop_bar(x)), None)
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
        continue
    i += 1

# A drop run = the choruses (and dips) between two other sections. Runs that sound
# alike get the same looks; a different-sounding run gets other ones.
FEATURES = (LOW, MID, HIGH, VOX, DRUMS, BASS, OTHER)


def silent(fa, fb):
    return any(i in GAPS for i in range(fa, fb))


# Fill-ins, corrected by the DJ's edits:
for s in sections:
    if s["kind"] == "chorus":
        # a fill where the drums keep going is no break in the drop: the drop runs through it
        s["fills"] = [f for f in s["fills"] if silent(*f) or mean(DRUMS, *f) <= 0.88]
        # a bar where the drop stops for silent beats is a down bar even without rekordbox's fill
        taken = {i for fa, fb in s["fills"] for i in range(fa, fb)}
        for x in range(s["a"], s["b"] - 3, 4):
            stops = sum(i in GAPS for i in range(x, x + 4)) >= 2
            drops_out = mean(DRUMS, x, x + 4) < 0.6 or mean(BASS, x, x + 4) < 0.5  # kick or bass pause
            if x not in taken and (stops or drops_out) and not drop_bar(x):
                s["fills"].append((x, x + 4))
        s["fills"].sort()
    elif s["kind"] == "up":
        # a build stays one region: only its last fill and silent ones cut it
        s["fills"] = [f for f in s["fills"] if silent(*f) or f[1] >= s["b"]]
    # a fill where the music runs on is a 2-beat flash at its end (the DJ's edits): the look
    # before it plays on through the fill-in's first beats
    s["fills"] = [f if silent(*f) else (max(f[0], f[1] - 2), f[1]) for f in s["fills"]]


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

clusters = []  # [features of the first run of each sound, ...]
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

# --- looks ---------------------------------------------------------------------
# Each role has a pool; pick() takes the effect the fewest other songs use, so every
# song's show differs. Calm on purpose: no strobes (NO_GO), periods in beats.
def pool(pattern, *extra):
    return [n for n in FX if re.fullmatch(pattern, n)] + [n for n in extra if n in FX]


MOVES = r"(Sweep|Swing|Bounce|Sway|Jump|Glide|Orbit|Rush)"
PULSING = r"(Fade|Swell|Flash|Gate)"
# role: (pool, period, colors, label)
ROLES = {
    # grooves, by what plays: kick alone, bass in, synth-led
    # period 2: the DJ's edit of the kick pulse (song 236069467, 2026-12-21). No Swell: it
    # peaks between the beats, the DJ wants the light on the beat (song 39226353)
    "pulse": (pool(r"Fest (Bars|Dots) Pulse(?!.*Swell).*", "Fest Bump", "Fest Pulse Wave"), 2, "M", "Kick pulse"),
    "motion": (pool(rf"Fest (Beams|Bars|Dots|Fills) {MOVES}( .*)?"), 2, "MA", "Bass groove"),
    # quiet roles: still looks only (no Fade/Swell/Flash/Gate envelope pulsing on its own)
    "flow": (pool(rf"Fest (Waves|Clouds)(?!.*{PULSING})( .*)?", "Fest Drift", "Fest Plasma", "Fest Hue Drift"), 8, "MA",
             "Synth flow"),
    "accent": (pool(r"Fest Sparks( .*)?", "Fest Twinkle", "Fest Shimmer", "Fest Chase Sparkle", "Fest Comet",
                    "Fest Meteor", "Fest Ripple", "Fest Note Ripples", "Fest Note Dots", "Fest Sinelon"),
               2, "A", "Accent"),
    "hats": (pool("", "Fest Twinkle", "Fest Shimmer", "Fest Sparkle Base", "Fest Sparks"), 0.5, "W", "Hats"),
    # a level meter / spotlight opening from empty to full over the build (ix automated)
    "build": (pool("", "Fest Meter", "Fest Spotlight"), 1, "A", "Build"),
    "build_top": (pool("", "Fest Glitter", "Fest Twinkle", "Fest Sparks", "Fest Chase Sparkle"), 1, "W",
                  "Glitter"),
    "drop_base": (pool(rf"Fest (Beams|Bars) {MOVES}( .*)?", "Fest Laser", "Fest Bars Pulse", "Fest Counter Waves",
                       "Fest Collide", "Fest Phaser", "Fest Bars"), 1, "MA", "Drop"),
    "drop_overlay": (pool(r"Fest (Dots|Beams) Rush( .*)?", "Fest Center Burst", "Fest Beam Burst",
                          "Fest Sparkle Base", "Fest Chase Sparkle", "Fest Ripple", "Fest Comet", "Fest Meteor",
                          "Fest Note Ripples"), 2, "A", "Drop accent"),
    "impact": (pool("", "Fest White Hit", "Fest Hit Hold") + ["Solid"], 1, "W", "Impact"),
    "drop_fill": (pool("", "Fest Glitter", "Fest Sparks", "Fest Chase Sparkle", "Fest Twinkle"), 0.25, "MA",
                  "Drop fill"),
    "fillup": (pool("", "Fest Fill Up", "Fest Ramp", "Fest Shake Fill"), None, "A", "Fill"),
    "rise": (pool("", "Fest Fill Up", "Fest Ramp"), 8, "W", "Rise"),
    "break": (pool(rf"Fest Clouds(?!.*{PULSING})( .*)?", "Fest Aurora", "Fest Drift", "Fest Plasma", "Fest Gradient",
                   "Fest Hue Drift"), 8, "MA", "Break"),
    "heartbeat": (pool("", "Fest Heartbeat"), 1, "M", "Heartbeat"),  # the DJ's own pick, not rotated
    "vocal": (pool("", "Fest Glow", "Fest Gradient", "Fest Shimmer"), 4, "AM", "Vocal"),
}
# role-specific settings that make an effect fit its job
TUNE = {"Fest Meter": dict(c1=40, c2=120), "Fest Spotlight": dict(c3=16), "Fest Sparkle Base": dict(c2=0)}
# The brightness plan: the light (0-1, all LEDs' mean, see light.ts) each role's look averages.
# Read off the DJ's own versions of 25433969 and 236069467: breaks and grooves about 0.2,
# drops 0.25-0.5, the outro under 0.2. Builds, impacts and fills keep the DJ's own curves.
LIGHT = {"pulse": 0.18, "motion": 0.25, "flow": 0.2, "accent": 0.08, "hats": 0.08, "break": 0.18,
         "vocal": 0.2, "drop_base": 0.4, "drop_overlay": 0.32}
LAST_DROP = 1.2  # the song's last drop run over the ones before it
OUTRO = 0.16
# Slider settings of light.ts VARIANTS
SETTINGS = {"stock": {}, "copies": dict(c3=31), "wide": dict(ix=200), "full": dict(ix=200, c3=31),
            # the DJ's kick pulse (song 236069467): full Tail and Amount, most Copies, wide
            "tuned": dict(ix=112, c1=255, c2=255, c3=31)}
# On the beat, or it looks late: a Swell is dark on the beat and peaks halfway to the next
BEAT_ROLES = ("pulse", "motion", "accent", "drop_base", "drop_overlay")
picked, taken = {}, set()


def role_setting(role, name):
    """The slider setting that gives `role` its light with this effect, None if it can't."""
    if role not in LIGHT or name not in PROFILES or name in TUNE:
        return "stock"
    if role in BEAT_ROLES and "Swell" in name:
        return None
    if role == "pulse" and re.match(r"Fest (Bars|Dots) Pulse", name):
        p = PROFILES[name]["tuned"]
        return "tuned" if max(p["motion"], p["depth"]) >= ALIVE else None
    return setting(PROFILES[name], LIGHT[role] * (LAST_DROP if role.startswith("drop") else 1))


def bri(key, role, values, k=1):
    """Brightness values for `key`'s look at `k` times its role's light, in the proportions of
    `values`; as they are when the look was not measured."""
    name = pick(key, role)
    if role not in LIGHT or name not in PROFILES or name in TUNE:
        return values
    return scaled(values, PROFILES[name][role_setting(role, name) or "stock"]["light"], LIGHT[role] * k)


def pick(key, role):
    """The effect of `key` (a role in one place: same key, same effect, linked looks)."""
    if key not in picked:
        suited = [n for n in ROLES[role][0] if role_setting(role, n)]
        name = choose(suited, USED, taken, SEED + zlib.crc32(key.encode()), TASTE)
        if name is None:  # none suits: any of the pool
            name = choose(ROLES[role][0], USED, taken, SEED + zlib.crc32(key.encode()), TASTE)
        if name is None:
            raise SystemExit(f"No effect for {role} on this strip's catalog")
        picked[key] = name
        taken.add(name)
    return picked[key]


def colors(spec):
    c = {"M": M, "A": A, "W": W}
    return [c[spec[0]], K, c[spec[1]] if len(spec) > 1 else K]


def make(key, role, col=None, **params):
    """(label, maker) for the effect picked for `key`."""
    name = pick(key, role)
    _, period, spec, label = ROLES[role]
    kw = SETTINGS[role_setting(role, name) or "stock"] | TUNE.get(name, {}) | params
    return f"{label}: {name.removeprefix('Fest ')}", lambda: effect(name, col or colors(spec), period, **kw)


def use(key, role, a, b, automation=None, layer=0, why="", at="", **params):
    """`at`: another brightness of the same effect, a look of its own."""
    label, mk = make(key, role, **params)
    return look(key + at, a, b, label, mk, automation, layer, why)


def ramp(a, b, A_, B_, lo, hi):
    """Keyframes for [a, b) of a straight lo..hi line over [A_, B_) (numbers or colors)."""
    def at(x):
        u = (x - A_) / max(1, B_ - A_)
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
    """The 2 bars before a drop (the DJ's bar 37-38 edit): held in the accent color for a
    bar, then up to full white, and a 2-beat white strobe into the drop. The song's only
    strobes are here: strobe-like looks anywhere else get annoying (the DJ, 2026-12-21)."""
    L = beat_ms(b - 2) - beat_ms(a)
    hold = beat_ms(a + 4) - beat_ms(a)
    use("predrop", "fillup", a, b - 2, lambda _: {"bri": [kf(0, 120), kf(hold, 120), kf(L, 255)],
                                                  "col0": [kf(0, A), kf(hold, A), kf(L, W)]},
        why=why + ": before the drop, held, then up to full white", periodFit=1)
    flash(b - 2, b, why + ": a short white strobe into the drop", col=W)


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
        bri += [kf(t0, 0), kf(t1, 0)] if i in gaps else [kf(t0, 255), kf(t1, 40)]
    place("Fill stop", a, b, effect("Solid", [M]), {"bri": bri},
          why=f"{why}; silent beats {[g - a + 1 for g in gaps]} go black")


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
    """A chill build: a level meter that climbs from empty to full over the whole build,
    brighter and from blue to magenta, kicking on each beat, speeding up in steps. No strobes."""
    parts = pieces(s)
    if not parts:
        return
    a, end = s["a"], parts[-1][1]
    # the DJ's edits (song 236069467): a steady 1-beat pulse (no speed-ups), the spotlight
    # only over the last 8 bars (opened as far as the whole build has come), and both looks
    # going dark over the last 2 beats: a pull-back before what comes next
    light = end - 32

    def out(keys, x, y):
        if y < end or y - x < 4:
            return keys
        return keys[:-1] + [kf(beat_ms(y - 2) - beat_ms(x), keys[-1]["v"]), kf(keys[-1]["t"], 0)]
    for x, y in parts:
        # before the spotlight: the base look of what plays, in up to 8-bar chunks, held low
        for gx in range(x, min(y, light), 32):
            gy = min(y, light, gx + 32)
            role, what = groove_class(gx, gy)
            lo, hi = bri(f"groove_{role}", role, [90, 140], 0.7)
            use(f"groove_{role}", role, gx, gy, lambda L, lo=lo, hi=hi: {"bri": [kf(0, lo), kf(L, hi)]}, at="_low",
                why=base + f": build, before the spotlight: {what}")
        if y > light:
            sx = max(x, light)
            label, mk = make("build", "build")
            place(label, sx, y, mk(), {"ix": ramp(sx, y, a, end, 10, 255),
                                       "bri": out(ramp(sx, y, a, end, 120, 255), sx, y),
                                       "col0": ramp(sx, y, a, end, A, M)},
                  why=base + ": build, the spotlight opening to full over its last 8 bars")
        label, mk = make("build_top", "build_top")
        place(label, x, y, mk(), {"ix": ramp(x, y, a, end, 0, 170), "bri": out(ramp(x, y, a, end, 40, 210), x, y)},
              layer=1, why=base + ": glitter getting denser and brighter towards the drop")
    vocal_overlay(a, end, base)


def unit(key, role, a, spans, why, layer=1, **params):
    """The 8-bar unit on `layer`: one look for bars 1-4, another for bars 5-8 of every 32 beats
    from beat a, cut where `spans` (the music without its fill-ins) stop."""
    for pa, pb in spans:
        x = pa
        while x < pb:
            nxt = min(pb, a + ((x - a) // 16 + 1) * 16)
            half = (x - a) // 16 % 2
            use(f"{key}_{half}", role, x, nxt, layer=layer,
                why=why + f", bars {half * 4 + 1}-{half * 4 + 4} of the 8-bar unit",
                bri=bri(f"{key}_{half}", role, [150])[0], **params)
            x = nxt


def drop(s, base):
    """The DJ's drop (song 236069467): a white hit on layer 0 every 2 bars, and over it 8 bars
    of a white accent look, then 8 bars of the drop look (no closing flash: strobes only
    before drops); the looks alternate on across the run's phrases. The last phrase of a run of
    several eases off: a gentle rise under the vocal glow."""
    a, b, c = s["a"], s["b"], s["cluster"]
    why = f"{base}: drop sound {c + 1} (alike drop runs share looks)"
    k, at = (LAST_DROP, "_last") if s["last_run"] else (1, "")
    if s["run_last"]:
        for pa, pb in pieces(s):
            label, mk = make("rise", "rise")
            place(label, pa, pb, mk(), {"bri": ramp(pa, pb, a, b, 30, 170)},
                  why=why + ": the run's last phrase eases off, rising gently under the vocal")
        vocal_overlay(a, b, base)
        return
    if s["last_run"]:
        why += ", the song's last drop: brighter"
    for pa, pb in pieces(s):
        for x in range(a + -(-(pa - a) // 8) * 8, pb, 8):  # on the run's 2-bar grid, off the fills
            # on a kick: the bar's first one when none lands on the grid's beat
            x = next((i for i in range(x, min(x + 4, pb)) if KICK[i]), x)
            if x + 2 <= pb:
                hit = looks.get("impact")
                if hit:
                    place("", x, x + 2, parent=hit, why=why + ": a white hit every 2 bars")
                else:
                    label, mk = make("impact", "impact")
                    looks["impact"] = place(label, x, x + 2, mk(),
                                            {"bri": [kf(0, 130), kf(beat_ms(x + 2) - beat_ms(x), 0, -0.6)]},
                                            why=why + ": a white hit every 2 bars")
        x = pa
        while x < pb:
            nxt = min(pb, a + ((x - a) // 32 + 1) * 32)
            accent = ((x - a) // 32 + s["run_blocks"]) % 2 == 0
            if accent:
                use(f"overlay{c}", "drop_overlay", x, nxt, layer=1, col=[W, K, K], at=at,
                    bri=bri(f"overlay{c}", "drop_overlay", [255], k)[0],
                    why=why + ": 8 bars of the white accent look")
            else:
                label, mk = make(f"drop{c}", "drop_base", bri=bri(f"drop{c}", "drop_base", [255], k)[0])
                look(f"drop{c}{at}", x, nxt, label, mk, layer=1, why=why + ": 8 bars of the drop look")
            x = nxt


def vocal_overlay(a, b, why):
    """A soft glow on layer 2 over the bars where the vocal stem sings."""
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
        # a line one bar short of the phrase edge covers the whole phrase (one bar in looks random)
        start = a if start - a <= 4 else start
        end = b if b - end <= 4 else end
        if end - start >= 8:
            glow, sung = vocal_bri(start, end, bri("vocal", "vocal", [120])[0])
            if sung:
                label, mk = make("vocal", "vocal")
                # own region, not a linked copy: its curve follows this line's own beats
                place(label, start, end, mk(), {"bri": glow}, layer=2,
                      why=f"{why}; vocal line bars {start // 4 + 1}-{end // 4}, the glow follows "
                          f"the voice's loudness ({sung} s sung), dark in the breaths")
        i = j + 1


def follow_sound(key, role, a, b, top, why):
    """A quiet part with no beat to show: `key`'s still look, its light following how loud the
    music plays (dark when it stops) instead of pulsing on its own. Own region, not a linked
    copy: a copy would stretch the first region's curve over this one's music."""
    label, mk = make(key, role)
    place(label, a, b, mk(), {"bri": vocal_bri(a, b, top, "sound")[0]},
          why=f"{why}; a still look, its light following how loud the music plays")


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
    """Follows what plays in 4 to 16-bar chunks, each sound its own base look, with the
    8-bar accent unit on layer 1 and a shimmer on layer 2 where the hats are loud. The
    intro is its base look alone, coming up out of the dark (the DJ's edit)."""
    intro = s["kind"] == "intro"
    spans = pieces(s)
    for pa, pb in spans:
        chunks = []  # [role, a, b, what]
        for x in range(pa, pb, 16):
            y = min(pb, x + 16)
            role, what = groove_class(x, y)
            # a stub under 2 bars joins the chunk before; like chunks join up to 16 bars
            if chunks and (y - x < 8 or chunks[-1][0] == role and y - chunks[-1][1] <= 64):
                chunks[-1][2] = y
            else:
                chunks.append([role, x, y, what])
        for role, x, y, what in chunks:
            # the DJ's kick pulse (song 236069467): the bars narrow a little
            bars = role == "pulse" and pick(f"groove_{role}", role).startswith("Fest Bars Pulse")

            # the intro's curve is the DJ's own; the other grooves follow the brightness plan
            lo, hi = (0, 120) if intro else bri(f"groove_{role}", role, [150, 210])

            def auto(L, bars=bars, lo=lo, hi=hi):
                return {"bri": [kf(0, lo), kf(L, hi)]} | ({"ix": [kf(0, 120), kf(L, 105)]} if bars else {})
            why = f"{base}: {what} (bars {x // 4 + 1}-{y // 4})"
            if role == "flow" and not intro and "sound" in FACTS:
                follow_sound(f"groove_{role}", role, x, y, hi, why)
                continue
            use(f"groove_{role}", role, x, y, auto, why=why)
    if intro:
        return
    unit("groove_accent", "accent", s["a"], spans, base + ": groove accents")
    high = mean(HAT, s["a"], body(s))
    if high > 0.6:
        for pa, pb in spans:
            use("hats", "hats", pa, pb, layer=2, bri=bri("hats", "hats", [160])[0], why=f"{base}: a hat between {high * 100:.0f}% of the beats")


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
                use("heartbeat", "heartbeat", x, y,
                    why=base + f": drums and bass in the breakdown (drums {mean(DRUMS, x, y):.2f}, "
                               f"bass {mean(BASS, x, y):.2f}): a heartbeat on the beat, nothing on top")
                continue
            top, low, end = bri("break", "break", [255, 110, 150])
            if "sound" in FACTS:
                follow_sound("break", "break", x, y, top, base + ": break")
            else:
                use("break", "break", x, y,
                    lambda L, n=y - x: {"bri": [kf(0, top), kf(L / max(1, n / 4), low, -0.5), kf(L, end)]},
                    why=base + ": break, slow and calm")
            vocal_overlay(x, y, base)


# the drops pick first: a song's first-drop effect is one no other song uses, while one is left
for c in range(len(clusters)):
    pick(f"drop{c}", "drop_base")

prev_kind = None
for k, s in enumerate(sections):
    if s["kind"] == "up" and k + 1 < len(sections) and sections[k + 1]["kind"] == "chorus" and s["b"] - s["a"] > 8:
        # the last 2 bars before a drop are the pre-drop fill, whatever rekordbox's fills say
        s["fills"] = [f for f in s["fills"] if f[1] <= s["b"] - 8] + [(s["b"] - 8, s["b"])]
        s["predrop"] = True
for s in sections:
    a, b, kind = s["a"], s["b"], s["kind"]
    parts = pieces(s)
    body_end = parts[-1][1] if parts else a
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
        L = beat_ms(b) - beat_ms(a)
        key, role = ("drop0", "drop_base") if "drop0" in picked else ("groove_motion", "motion")
        label, mk = make(key, role)
        top, low = bri(key, role, [255, 90], OUTRO / LIGHT[role])
        place(label, a, b, mk(), {"bri": [kf(0, top), kf(L, low)], "col0": [kf(0, M), kf(L, A)]},
              why=base + ": outro groove fades to the accent color")
        prev_kind = kind
        continue
    for fa, fb in s["fills"]:
        if s.get("predrop") and fb == b:
            predrop(fa, fb, base)
            continue
        fill(fa, fb, f"{base}: rekordbox fill-in at bar {fa // 4 + 1}", in_drop=kind == "chorus")
    prev_kind = kind

# --- doubts: where the analyses disagree, for the DJ to look at first --------------
doubts = []
if abs(FACTS["gridOffsetMs"]) >= 60:
    doubts.append(f"the kicks sit {FACTS['gridOffsetMs']} ms off rekordbox's beat grid: check the grid")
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
