"""A song's two colors, main and accent: a pair no other song has (the DJ, 2026-12-29)."""
import colorsys

# Hues in degrees (past 360 is red again), by how energetic the song is: main from-to, accent from-to.
FAMILIES = [
    ((195, 258), (150, 330)),  # calm: blues and violets
    ((261, 330), (180, 405)),  # mid: magentas and violets
    ((333, 375), (200, 405)),  # high: reds
]
STEP = 3  # degrees between two hues tried
APART = 30  # degrees between a song's main and accent, at least


def gap(a, b):
    d = abs(a - b) % 360
    return min(d, 360 - d)


def rgb(hue):
    return [round(255 * c) for c in colorsys.hsv_to_rgb(hue % 360 / 360, 1, 1)]


def hue(color):
    return 360 * colorsys.rgb_to_hsv(*(c / 255 for c in color))[0]


def pick(level, used, seed):
    """The pair of family `level` farthest from every pair in `used`, also from those the other way
    round; the seed picks among equals. Accents skip 45-150 degrees: muddy on LEDs, and green clashes with red."""
    (m0, m1), (a0, a1) = FAMILIES[level]
    pairs = [(m, a) for m in range(m0, m1 + 1, STEP) for a in range(a0, a1 + 1, STEP)
             if not 45 < a % 360 < 150 and gap(m, a) >= APART]
    first = seed % len(pairs)
    taken = {(hue(m), hue(a)) for m, a in used}
    taken |= {(a, m) for m, a in taken}
    m, a = max(pairs[first:] + pairs[:first],
               key=lambda p: min((gap(p[0], x) + gap(p[1], y) for x, y in taken), default=0))
    return rgb(m), rgb(a)


def selfcheck():
    for level in range(3):
        used = []
        for seed in range(12):
            pair = pick(level, used, seed * 7919)
            assert pair not in used and pair[::-1] not in used
            assert gap(hue(pair[0]), hue(pair[1])) > APART - 1
            used.append(pair)
