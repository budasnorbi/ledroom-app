"""LED show generator v2: cuts the show on rekordbox's phrases and fill-ins, and
uses Demucs stems, 3-band energy and 16th-note hits for accents.

Usage: make_show2.py song.json deep.json catalog.json device_id out.json
Writes the regions plus a `reasons` list (why each region looks as it does), so
the DJ's corrections can be checked against the reasoning."""
import json
import sys
import uuid

SONG = json.load(open(sys.argv[1]))
DEEP = json.load(open(sys.argv[2]))
CATALOG = json.load(open(sys.argv[3]))
DEVICE = sys.argv[4]
OUT = sys.argv[5]

FX = CATALOG["effects"]
BEAT = [b["ms"] for b in SONG["beats"]]
N = len(BEAT)
END_MS = SONG["decodedS"] * 1000
GAPS = {i for i, g in enumerate(SONG["structure"]["gap"]) if g}
LOW, MID, HIGH = (DEEP["bands"][k] for k in ("low", "mid", "high"))
HITS = DEEP["hits16"]
STEMS = DEEP.get("stems") or {}
VOX = STEMS.get("vocals") or [0.0] * N
BASS = STEMS.get("bass") or LOW
CUES = sorted(c["InMsec"] for c in SONG.get("cues") or [] if c["Kind"] > 0)

M, A = [255, 0, 110], [0, 140, 255]
W, K = [255, 255, 255], [0, 0, 0]


def beat_ms(i):  # i: 0-based beat; the song's end past the last beat
    return BEAT[i] if i < N else END_MS


def mean(xs, a, b):
    seg = xs[a:b]
    return sum(seg) / len(seg) if seg else 0.0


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


def place(label, a, b, eff=None, automation=None, layer=0, parent=None, why=""):
    """Region over beats [a, b) (0-based)."""
    s, e = beat_ms(a), beat_ms(b)
    r = dict(id=str(uuid.uuid4()), songId=SONG["id"], startMs=round(s, 3), endMs=round(e, 3),
             deviceId=DEVICE, segId=0, allStrips=True, allSegments=True)
    if layer:
        r["layer"] = layer
    if parent:
        r["parentId"] = parent["id"]
    else:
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
    looks[key] = place(label, a, b, eff, automation(beat_ms(b) - beat_ms(a)) if automation else None,
                       layer, why=why)
    return looks[key]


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

choruses = [p for p in phrases if p["kind"] == "chorus"]
energy_of = {id(p): mean(LOW, p["a"], p["b"]) + mean(MID, p["a"], p["b"]) for p in choruses}
peak_ids = {id(p) for p in sorted(choruses, key=lambda p: -energy_of[id(p)])[:max(1, len(choruses) // 3)]}

# --- looks ---------------------------------------------------------------------
GROOVE = lambda: effect("Fest Bump", [M, K, K], 1, ix=64, c1=40)
HATS = lambda: effect("Fest Twinkle", [A, K, K], 0.5, ix=40, c1=64)
BUILD = lambda: effect("Fest Shutter", [A, K, K], 1)
RISER = lambda: effect("Fest Riser Strobe", [W, K, K], None, periodFit=1)
DROP_A = lambda: effect("Fest Odd Even", [M, K, A], 0.5, ix=16, c1=64, o2=True)
DROP_B = lambda: effect("Fest Bars Pulse", [M, K, A], 1)
BURST = lambda: effect("Fest Center Burst", [A, K, K], 4)
PEAK = lambda: effect("Fest Laser", [M, K, A], 0.5, o2=True)
SPARKLE = lambda: effect("Fest Sparkle Base", [W, K, W], 0.25, c2=0, bri=140)
BREAK = lambda: effect("Fest Aurora", [M, K, A], 8)
VOCAL = lambda: effect("Fest Glow", [A, K, M], 4, bri=120)


def bar_curve(values, a, b, lo, hi):
    """Brightness keyframes per bar following `values` (0..1), from lo to hi."""
    s = beat_ms(a)
    pts = []
    for bar in range(a, b, 4):
        v = lo + (hi - lo) * mean(values, bar, min(b, bar + 4))
        pts.append(kf(beat_ms(bar) - s, round(v)))
    pts.append(kf(beat_ms(b) - s, pts[-1]["v"]))
    return pts


def fill(a, b, why):
    """A fill-in over beats [a, b): stop hits when the music stops, else a rising strobe."""
    gaps = [i for i in range(a, b) if i in GAPS]
    if not gaps:
        look("fill", a, b, "Fill", lambda: effect("Fest Strobe", [A, K, K], 0.25, ix=40),
             lambda L: {"bri": [kf(0, 80), kf(L, 255)], "col0": [kf(0, A), kf(L, W)]},
             why=why + "; music keeps going: rising 16th strobe")
        return
    s = beat_ms(a)
    bri = []
    for i in range(a, b):
        t0, t1 = beat_ms(i) - s, beat_ms(i + 1) - s
        bri += [kf(t0, 0), kf(t1, 0)] if i in gaps else [kf(t0, 255), kf(t1, 40)]
    place("Fill stop", a, b, effect("Solid", [M]), {"bri": bri},
          why=f"{why}; silent beats {[g - a + 1 for g in gaps]} of the fill go black")


def offbeat_hats(a, b):
    """Hats on the off-beat (16th slot 3 of 4) stronger than on the beat: a groove that skips."""
    hi = HITS["high"]
    on = mean([hi[i * 4] for i in range(a, b) if i * 4 < len(hi)], 0, b - a)
    off = mean([hi[i * 4 + 2] for i in range(a, b) if i * 4 + 2 < len(hi)], 0, b - a)
    return off > on * 1.15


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
        if end - start >= 8:
            look("vocal", start, end, "Vocal", VOCAL, layer=2,
                 why=f"{why}; vocal stem sings bars {start // 4 + 1}-{end // 4}")
        i = j + 1


chorus_n = 0
prev_kind = None
for p in phrases:
    if p is not phrases[0]:
        prev_kind = phrases[phrases.index(p) - 1]["eff"]
    p["eff"] = p["kind"]
    a, b, kind, label = p["a"], p["b"], p["kind"], p["label"]
    body_end = p["fill"] if p["fill"] is not None else b
    base = f"rekordbox phrase {label} (bars {a // 4 + 1}-{b // 4})"
    if kind == "intro":
        look("groove", a, body_end, "Intro groove", GROOVE,
             lambda L: {"bri": [kf(0, 140), kf(L, 210)]}, why=base + ": kick pulse, restrained")
        if mean(HIGH, a, body_end) > 0.5:
            look("hats", a, body_end, "Hats", HATS, layer=1,
                 why=f"{base}: high band {mean(HIGH, a, body_end):.2f}, hats audible")
    elif kind in ("up", "verse", "bridge") and prev_kind == "intro" and mean(LOW, a, body_end) > 0.75:
        look("groove", a, body_end, "Intro groove", GROOVE, lambda L: {"bri": [kf(0, 140), kf(L, 210)]},
             why=f"{base}: rekordbox calls it Up but kick and bass run full (low {mean(LOW, a, body_end):.2f}): groove goes on")
        if mean(HIGH, a, body_end) > 0.5:
            look("hats", a, body_end, "Hats", HATS, layer=1, why=base + ": hats audible")
        p["eff"] = "intro"  # the next phrase follows an intro too
    elif kind in ("up", "verse", "bridge"):
        # bass out at the end of a build: the riser starts where the bass stem drops away
        riser_from = body_end
        for bar in range(a, body_end, 4):
            if mean(BASS, bar, body_end) < 0.35 and body_end - bar <= 16:
                riser_from = bar
                break
        if riser_from - a >= 4:
            look("build", a, riser_from, "Build", BUILD,
                 lambda L: {"period": [kf(0, 0), kf(L / 3, -1), kf(2 * L / 3, -2)],
                            "bri": [kf(0, 110), kf(L, 255, 0.4)], "col0": [kf(0, A), kf(L, M)]},
                 why=base + ": build, shutter speeds up")
        if body_end > riser_from:
            look("riser", riser_from, body_end, "Riser", RISER,
                 lambda L: {"bri": [kf(0, 90), kf(L, 255, 0.5)]},
                 why=f"{base}: bass stem drops out at bar {riser_from // 4 + 1}, riser")
    elif kind == "chorus":
        chorus_n += 1
        impact = looks.get("impact")
        if prev_kind == "chorus":
            pass  # the drop goes on: no new impact
        elif impact:
            place("", a, a + 2, layer=1, parent=impact, why=base + ": impact on the drop")
        else:
            looks["impact"] = place("Impact", a, a + 2, effect("Solid", [W]),
                                    {"bri": [kf(0, 255), kf(beat_ms(a + 2) - beat_ms(a), 0, -0.6)]},
                                    layer=1, why=base + ": impact on the drop")
        if id(p) in peak_ids:
            look("peak", a, body_end, "Peak", PEAK, why=f"{base}: one of the loudest choruses "
                 f"(low+mid {energy_of[id(p)]:.2f}): laser")
            look("sparkle", a, body_end, "Sparkle", SPARKLE, layer=1, why=base + ": peak sparkle")
        elif offbeat_hats(a, body_end):
            look("dropA", a, body_end, "Drop", DROP_A,
                 why=base + ": off-beat hats stronger than on-beat: odd/even on half beats")
        else:
            look("dropB", a, body_end, "Drop groove", DROP_B, why=base + ": straight groove: bar pulse")
            look("burst", a, body_end, "Bar burst", BURST, layer=1, why=base + ": a burst every bar")
    elif kind == "down":
        look("break", a, body_end, "Break", BREAK,
             lambda L: {"bri": [kf(0, 255), kf(L / max(1, (body_end - a) / 4), 110, -0.5), kf(L, 150)]},
             why=base + ": break, slow aurora")
        vocal_overlay(a, body_end, base)
    elif kind == "outro":
        place("Outro", a, b - 4, DROP_B(), {"bri": [kf(0, 255), kf(beat_ms(b - 4) - beat_ms(a), 90)],
                                            "col0": [kf(0, M), kf(beat_ms(b - 4) - beat_ms(a), A)]},
              why=base + ": outro groove fades to blue")
        place("End", b - 4, b, effect("Solid", [A]),
              {"bri": [kf(0, 160), kf(beat_ms(b) - beat_ms(b - 4), 0, -0.5)]}, why=base + ": last bar out")
        continue
    if kind in ("chorus",):
        vocal_overlay(a, body_end, base)
    if p["fill"] is not None:
        fill(p["fill"], b, f"{base}: rekordbox fill-in from beat {p['fill'] - a + 1}")

json.dump({"songId": SONG["id"], "palette": [M, A], "regions": regions, "reasons": reasons},
          open(OUT, "w"))
own = sum(1 for r in regions if "parentId" not in r)
print(f"{len(regions)} regions, {own} looks, {len(regions) - own} linked copies")
for r in reasons:
    print(f"bars {r['bars'][0]:3}-{r['bars'][1]:3} L{r['layer']} {r['look']:<13} {r['why']}")
