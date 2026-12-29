import type { WledEffect } from "@backend/nest/features/led/led.types";
import { cosApprox, lookEnvelope, lookMotion, MAX_LOOK_COPIES, sinApprox } from "./fest-looks";
import { storyAt } from "./fest-stories";
import { lookRecipe } from "@backend/nest/features/led/effect-catalog";
import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";

/**
 * TypeScript port of the festival_fx usermod effects (WLED repo:
 * usermods/festival_fx/festival_fx.cpp), the Fest and the Beat ones. Every effect
 * is a pure function of the pixel position and the cycle position, so the app can
 * draw them itself at display rate instead of relying on WLED's ~15 fps live view,
 * which aliases short flashes.
 *
 * Shapes are averaged over the width of a pixel (box filter, shapeAvg()), so edges
 * moving along the strip glide instead of jumping. Colors are computed as floats;
 * the firmware sends the same values to the LEDs at 16 bit per channel.
 *
 * Keep in sync with the C++ version when an effect changes.
 */

/** 256-entry RGB lookup for a WLED palette (null = palette 0: use the effect color). */
export type PaletteLut = Uint8Array | null;

export interface FestFrameInput {
  name: string;
  effect: WledEffect;
  len: number;
  /** Cycle count (floor of the position) and position within the cycle, 0..1. */
  cycle: number;
  frac: number;
  palette: PaletteLut;
  /** True on the first rendered frame of a new cycle (strobe never skips a flash). */
  newCycle: boolean;
}

/** RGB, 0..255 per channel (fractional). */
type Rgb = [number, number, number];

const BLACK: Rgb = [0, 0, 0];
const WHITE: Rgb = [255, 255, 255];

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * Cycle `cycle` modulo `n`, 0..n-1 also for cycles below 0 (a clock running
 * backwards), so the steps stay in order across cycle 0. As the C++ cycleMod().
 */
const cycleMod = (cycle: number, n: number) => ((cycle % n) + n) % n;

/** a towards b by t (0..1). */
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t
];

/** A light of `color` at `level` added over `under` (light adds up). */
const addLight = (under: Rgb, color: Rgb, level: number): Rgb =>
  screen(under, [color[0] * level, color[1] * level, color[2] * level]);

/** Light added like overlapping beams. */
const screen = (a: Rgb, b: Rgb): Rgb =>
  [0, 1, 2].map((k) => 255 - ((255 - a[k]) * (255 - b[k])) / 255) as Rgb;

/** Fully saturated color of hue h (in turns, wraps around), as the C++ hueColor(). */
function hueColor(h: number): Rgb {
  h -= Math.floor(h);
  const f = (n: number) => {
    const k = (n + h * 6) % 6;
    return 255 * (1 - Math.max(0, Math.min(k, 4 - k, 1)));
  };
  return [f(5), f(3), f(1)];
}

/** WLED hashInt() (wled00/util.cpp), 32-bit unsigned. */
function hashInt(s: number): number {
  s = Math.imul((s >>> 16) ^ s, 0x45d9f3b) >>> 0;
  s = Math.imul((s >>> 16) ^ s, 0x45d9f3b) >>> 0;
  return ((s >>> 16) ^ s) >>> 0;
}

/** A shape along the strip, piecewise linear through the points [s, v] (s ascending), 0 outside. */
type Shape = [number, number][];
const FAR = 1e9;

/** Average of a shape over [lo, hi] (a pixel's extent), as the C++ shapeAvg(). */
function shapeAvg(pts: Shape, lo: number, hi: number): number {
  let sum = 0;
  for (let k = 0; k + 1 < pts.length; k++) {
    const [s0, v0] = pts[k];
    const [s1, v1] = pts[k + 1];
    const a = Math.max(lo, s0);
    const b = Math.min(hi, s1);
    if (b <= a || s1 <= s0) continue;
    sum += (v0 + ((v1 - v0) / (s1 - s0)) * ((a + b) / 2 - s0)) * (b - a);
  }
  return sum / (hi - lo);
}

/** Beam / comet over a pixel centred `behind` px behind its head: full over `size`, fading over `tail`. */
const beamLevel = (behind: number, size: number, tail: number) =>
  shapeAvg(
    [
      [0, 1],
      [size, 1],
      [size + tail, 0]
    ],
    behind - 0.5,
    behind + 0.5
  );

/** A dot `r` px wide each side with a full pixel wide core, over a pixel centred s px from it. */
const dotLevel = (s: number, r: number) =>
  shapeAvg(
    [
      [-r, 0],
      [-0.5, 1],
      [0.5, 1],
      [r, 0]
    ],
    s - 0.5,
    s + 0.5
  );

/** Soft edge over a pixel centred d px inside it, a linear ramp `soft` px wide. */
const softEdge = (d: number, soft: number) =>
  shapeAvg(
    [
      [-soft / 2, 0],
      [soft / 2, 1],
      [FAR, 1]
    ],
    d - 0.5,
    d + 0.5
  );

/** Length of the overlap of [a0, a1] and [b0, b1]. */
const overlap = (a0: number, a1: number, b0: number, b1: number) =>
  Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

/** Level of pixel i over zones of zoneLen px, zone z lit at zoneLevel(z) over its first litLen px. */
function zoneAvg(
  i: number,
  zoneLen: number,
  litLen: number,
  zones: number,
  zoneLevel: (z: number) => number
): number {
  let sum = 0;
  const z0 = Math.floor(i / zoneLen);
  const z1 = Math.min(Math.floor((i + 1) / zoneLen), zones - 1);
  for (let z = z0; z <= z1 && z < zones; z++) {
    const c = overlap(i, i + 1, z * zoneLen, z * zoneLen + litLen);
    if (c > 0) sum += c * zoneLevel(z);
  }
  return sum;
}

/** Average over [u0, u1] of a square wave of period 2 that is 1 on [1, 2). */
function squareAvg(u0: number, u1: number): number {
  const S = (u: number) => {
    const n = Math.floor(u / 2);
    return n + clamp01(u - 2 * n - 1);
  };
  return (S(u1) - S(u0)) / (u1 - u0);
}

const tri = (f: number) => 1 - Math.abs(2 * f - 1);

/** 0 at the start of a cycle, 1 in its middle, back to 0 at its end (a smooth breath). */
const breath = (f: number) => 0.5 - 0.5 * cosApprox(2 * Math.PI * f);

/** Brightness of a beat pulse: full at the cycle start, dimming by `amount` (0..1) toward its end. */
const beatPulse = (f: number, amount: number) => 1 - amount * (1 - (1 - f) * (1 - f));

/** Color c (0..255) with its hue turned by `angle` (radians): a rotation around the gray axis. */
function rotateHue(c: Rgb, angle: number): Rgb {
  const cs = cosApprox(angle);
  const k = (1 - cs) / 3;
  const s = sinApprox(angle) / Math.sqrt(3);
  const ch = (v: number) => Math.max(0, Math.min(255, v));
  return [
    ch(c[0] * (cs + k) + c[1] * (k - s) + c[2] * (k + s)),
    ch(c[0] * (k + s) + c[1] * (cs + k) + c[2] * (k - s)),
    ch(c[0] * (k - s) + c[1] * (k + s) + c[2] * (cs + k))
  ];
}

/** Render one effect frame; returns RGB triplets for `len` pixels, or null if unknown. */
export function renderFest(input: FestFrameInput): Uint8Array | null {
  const { name, effect: e, len, cycle, frac: f, palette, newCycle } = input;
  const out = new Uint8Array(len * 3);
  const bg = e.col[1] as Rgb;
  const col0 = e.col[0] as Rgb;
  const col2 = e.col[2] as Rgb;
  /** Second color of two-color effects: color 3, or color 1 when color 3 is black. */
  const second: Rgb = col2[0] || col2[1] || col2[2] ? col2 : col0;
  /** Palette color at pos (0..256, wraps), linear between entries; palette 0: color 1. */
  const paletteAt = (pos: number): Rgb => {
    if (!palette) return col0;
    const fl = Math.floor(pos);
    const a = (fl & 255) * 3;
    const b = ((fl + 1) & 255) * 3;
    const t = pos - fl;
    return [0, 1, 2].map((k) => palette[a + k] + (palette[b + k] - palette[a + k]) * t) as Rgb;
  };
  const fxColor = (i: number): Rgb => (e.o1 ? paletteAt(((i + 0.5) * 256) / len) : col0);
  /** Colors spread over pos (0..256, wraps): the palette, or color 1 to color 3 and back. */
  const spreadColor = (pos: number): Rgb => {
    if (palette) return paletteAt(pos);
    const u = pos / 256 - Math.floor(pos / 256);
    return mix(col0, second, 1 - Math.abs(2 * u - 1));
  };
  /** Beat effects: the palette over the strip, or color 1 with the default palette. */
  const beatColor = (i: number): Rgb => paletteAt(((i + 0.5) * 256) / len);
  const put = (i: number, c: Rgb) => {
    for (let k = 0; k < 3; k++) out[i * 3 + k] = Math.round(Math.max(0, Math.min(255, c[k])));
  };
  const each = (fn: (i: number) => Rgb) => {
    for (let i = 0; i < len; i++) put(i, fn(i));
  };
  const fillLevel = (level: number, color = fxColor) => each((i) => mix(bg, color(i), level));
  /** Strobe flash level: on for duty/256 (first frame always lit), then a fade over decay/256 of the rest. */
  const strobeLevel = (duty: number, decay: number) => {
    const on = duty / 256;
    if (newCycle || f <= on) return 1;
    if (!decay) return 0;
    return clamp01(1 - (f - on) / (((1 - on) * decay) / 256));
  };

  switch (name) {
    case "Fest Strobe":
      fillLevel(strobeLevel(e.ix, e.c1));
      break;
    case "Fest Step Chase": {
      if (len <= 1) return staticFrame(out, len, col0);
      const zones = Math.min(2 + (e.c1 >> 3), len);
      const zoneLen = len / zones;
      const litLen = (zoneLen * (1 + e.ix)) / 256;
      const tail = e.c2 >> 5;
      const bounce = e.o2 && zones > 2;
      let active: number;
      if (bounce) {
        const span = 2 * (zones - 1);
        const s = cycleMod(cycle, span);
        active = s < zones ? s : span - s;
      } else active = cycleMod(cycle, zones);
      const zoneLevel = (zone: number) => {
        const behind = (active + zones - zone) % zones;
        if (behind === 0) return 1;
        if (!bounce && behind <= tail) return clamp01(1 - (behind + f) / (tail + 1));
        return 0;
      };
      each((i) => mix(bg, fxColor(i), zoneAvg(i, zoneLen, litLen, zones, zoneLevel)));
      break;
    }
    case "Fest Bump": {
      const floor = e.c1 / 255;
      fillLevel(floor + (1 - floor) * Math.pow(1 - f, 1 + Math.floor(e.ix / 16)));
      break;
    }
    case "Fest Gate": {
      const steps = Math.min(Math.max(e.c3, 1), 16);
      const step = cycleMod(cycle, steps);
      const pattern = e.c1 | (e.c2 << 8);
      let level = 0;
      if (pattern & (1 << step)) {
        const on = e.ix / 256;
        level = e.ix === 255 || f < on ? 1 : clamp01(1 - (f - on) / ((1 - on) * 0.5));
      }
      fillLevel(level);
      break;
    }
    case "Fest Alt Strobe": {
      const secondCycle = (cycle & 1) === 1;
      const lit = f < e.ix / 256;
      const partA = lit && !secondCycle ? col0 : bg;
      const partB = lit && secondCycle ? second : bg;
      const split = Math.floor(e.c1 / 86);
      each((i) => {
        const b =
          split === 0
            ? secondCycle
              ? 1
              : 0
            : split === 1
              ? overlap(i, i + 1, len / 2, FAR)
              : i & 1;
        return mix(partA, partB, b);
      });
      break;
    }
    case "Fest Center Burst": {
      if (len <= 1) return staticFrame(out, len, col0);
      const half = len / 2;
      let radius = half * f;
      if (e.o2) radius = half - radius;
      const width = e.ix === 255 ? FAR : 1 + (half * e.ix) / 256;
      const fade = e.c1 ? 1 + (half * e.c1) / 256 : 0;
      const ring: Shape = [
        [-fade, 0],
        [0, 1],
        [width, 1],
        [width, 0]
      ];
      each((i) => {
        const dist = Math.abs(i + 0.5 - half);
        const behind = e.o2 ? dist - radius : radius - dist;
        return mix(bg, fxColor(i), shapeAvg(ring, behind - 0.5, behind + 0.5));
      });
      break;
    }
    case "Fest Fill Up": {
      if (len <= 1) return staticFrame(out, len, col0);
      const amount = e.o3 ? 1 - f : f;
      const span = e.o2 ? len / 2 : len;
      const soft = 0.5 + (span * e.ix) / 512;
      each((i) => {
        const pos = e.o2 ? Math.abs(i + 0.5 - len / 2) : i + 0.5;
        return mix(bg, fxColor(i), softEdge(amount * span - pos, soft));
      });
      break;
    }
    case "Fest Glitter": {
      const peak = Math.pow(1 - f, 1 + Math.floor(e.c1 / 32));
      const seed = Math.imul(cycle, 2654435761 | 0) >>> 0;
      each((i) => {
        const h = hashInt((seed ^ Math.imul(i, 0x9e3779b9 | 0)) >>> 0);
        if ((h & 0xff) >= e.ix) return bg;
        return mix(bg, e.o1 ? paletteAt((h >>> 8) & 0xff) : col0, peak);
      });
      break;
    }
    case "Fest Color Step": {
      const count = 2 + Math.floor(e.ix / 18);
      const idx = cycleMod(cycle, count);
      let c = paletteAt((idx * 256) / count);
      if (e.c1) {
        const fade = (e.c1 + 1) / 256;
        if (f < fade) c = mix(paletteAt((((idx + count - 1) % count) * 256) / count), c, f / fade);
      }
      each(() => c);
      break;
    }
    case "Fest Scanner": {
      if (len <= 1) return staticFrame(out, len, col0);
      const backwards = (cycle & 1) === 1;
      let head = len * f;
      if (backwards) head = len - head;
      const size = 1 + (len * e.ix) / 1024;
      const tail = (len * e.c1) / 256;
      each((i) => {
        let level = 0;
        for (let k = 0; k < (e.o2 ? 2 : 1); k++) {
          const x = k ? len - (i + 0.5) : i + 0.5;
          level = Math.max(level, beamLevel(backwards ? x - head : head - x, size, tail));
        }
        return mix(bg, fxColor(i), level);
      });
      break;
    }
    case "Fest Shutter": {
      if (len <= 1) return staticFrame(out, len, col0);
      const slats = Math.min(1 + (e.c2 >> 4), len);
      const slatLen = len / slats;
      const half = slatLen / 2;
      const q = Math.min(1, f / ((e.ix + 1) / 256));
      const radius = half * (e.o2 ? q : 1 - q);
      const soft = 0.5 + (half * e.c1) / 256;
      each((i) =>
        mix(bg, fxColor(i), softEdge(radius - Math.abs(((i + 0.5) % slatLen) - half), soft))
      );
      break;
    }
    case "Fest Pulse Wave": {
      if (len <= 1) return staticFrame(out, len, col0);
      const span = e.o2 ? len : len / 2;
      const width = 1 + (span * e.ix) / 512;
      const trail = (span * e.c2) / 256;
      const front = width + f * (span + trail); // fully lit at its origin on the beat
      const dim = Math.pow(1 - f, 1 + Math.floor(e.c1 / 32));
      each((i) => {
        const x = e.o2 ? i + 0.5 : Math.abs(i + 0.5 - len / 2);
        return mix(bg, fxColor(i), beamLevel(front - x, width, trail) * dim);
      });
      break;
    }
    case "Fest Random Zones": {
      const zones = Math.min(2 + (e.c1 >> 3), Math.max(len, 2));
      const lit = 1 + Math.floor(e.ix / 64);
      const zoneLen = len / zones;
      const level = Math.pow(1 - f, Math.floor(e.c2 / 32));
      const picks = Array.from({ length: lit }, (_, k) => randomZone(cycle, k, zones));
      const zoneLevel = (zone: number) => (picks.includes(zone) ? level : 0);
      each((i) => mix(bg, fxColor(i), zoneAvg(i, zoneLen, zoneLen, zones, zoneLevel)));
      break;
    }
    case "Fest Ramp": {
      const t = e.o2 ? 1 - f : f;
      const floor = e.c1 / 255;
      fillLevel(floor + (1 - floor) * Math.pow(t, Math.pow(2, (128 - e.ix) / 43)));
      break;
    }
    case "Fest Laser": {
      if (len <= 1) return staticFrame(out, len, col0);
      const span = e.o2 ? len / 2 : len;
      const width = 1 + (span * e.ix) / 512;
      const tail = (span * e.c1) / 256;
      const head = f * (span + width + tail);
      each((i) => {
        const c = i + 0.5;
        const xa = e.o2 ? c - len / 2 : c;
        const xb = e.o2 ? len / 2 - c : len - c;
        const la = beamLevel(head - xa, width, tail) * clamp01(xa + 0.5);
        const lb = beamLevel(head - xb, width, tail) * clamp01(xb + 0.5);
        return mix(mix(bg, fxColor(i), la), second, lb);
      });
      break;
    }
    case "Fest Comet": {
      if (len <= 1) return staticFrame(out, len, col0);
      const span = e.o2 ? len / 2 : len;
      const head = Math.pow(f, 1 + e.c2 / 64) * span;
      const size = 1 + (span * e.ix) / 512;
      const tail = (span * e.c1) / 256;
      each((i) => {
        const c = i + 0.5;
        return mix(bg, fxColor(i), beamLevel(head - (e.o2 ? Math.min(c, len - c) : c), size, tail));
      });
      break;
    }
    case "Fest Rainbow Strobe": {
      const level = strobeLevel(e.ix, e.c2);
      const hue = ((cycle >>> 0) * (32 + (e.c1 >> 1))) & 255;
      const first = paletteAt(hue);
      const other = paletteAt(hue + 128);
      each((i) => mix(bg, mix(first, other, e.o2 ? overlap(i, i + 1, len / 2, FAR) : 0), level));
      break;
    }
    case "Fest Color Blocks": {
      const blocks = 2 + Math.floor(e.ix / 18);
      const blockLen = (e.o2 ? len / 2 : len) / blocks;
      const shift = cycleMod(cycle, blocks);
      const amount = e.c1 ? Math.min(1, f / ((e.c1 + 1) / 256)) : 1;
      const blockColor = (b: number): Rgb => {
        const idx = (b + shift) % blocks;
        const col = paletteAt((idx * 256) / blocks);
        return amount < 1
          ? mix(paletteAt((((idx + blocks - 1) % blocks) * 256) / blocks), col, amount)
          : col;
      };
      each((i) => {
        const c = i + 0.5;
        const x = e.o2 ? Math.min(c, len - c) : c;
        const lo = Math.max(0, x - 0.5);
        const hi = x + 0.5;
        const b0 = Math.min(Math.floor(lo / blockLen), blocks - 1);
        const b1 = Math.min(Math.floor(hi / blockLen), blocks - 1);
        const col = blockColor(b0);
        return b1 !== b0 ? mix(col, blockColor(b1), (hi - b1 * blockLen) / (hi - lo)) : col;
      });
      break;
    }
    case "Fest Twinkle": {
      const twinkleLen = (4096 + e.c1 * 240) / 65536;
      const seed = Math.imul(cycle, 2654435761 | 0) >>> 0;
      each((i) => {
        const h = hashInt((seed ^ Math.imul(i, 0x9e3779b9 | 0)) >>> 0);
        let level = 0;
        if ((h & 0xff) < e.ix) {
          const start = (((h >>> 8) & 0xffff) / 65536) * (1 - twinkleLen);
          const u = (f - start) / twinkleLen;
          if (u >= 0 && u < 1) level = 0.5 - 0.5 * cosApprox(2 * Math.PI * u);
        }
        return mix(bg, e.o1 ? paletteAt(h >>> 24) : col0, level);
      });
      break;
    }
    case "Fest Ripple": {
      if (len <= 1) return staticFrame(out, len, col0);
      const h = hashInt(Math.imul(cycle, 2654435761 | 0) >>> 0);
      const center = ((h & 0xffff) / 65536) * len;
      const radius = f * len * (0.1 + (0.9 * e.c1) / 255);
      const width = 1 + (len * e.ix) / 1024;
      const fade = (1 - f) * (1 - f);
      const ring: Shape = [
        [-width, 0],
        [-0.5, 1], // a full pixel wide crest: full brightness wherever the ring is
        [0.5, 1],
        [width, 0]
      ];
      const color = e.o1 ? paletteAt(h >>> 24) : col0;
      each((i) => {
        const s = Math.abs(i + 0.5 - center) - radius;
        return mix(bg, color, shapeAvg(ring, s - 0.5, s + 0.5) * fade);
      });
      break;
    }
    case "Fest Stack Strobe": {
      const level = strobeLevel(e.c2, 0);
      const levels = 1 + Math.floor(e.ix / 52);
      const perLevel = 1 + (e.c1 >> 3);
      const zones = Math.min(
        1 << cycleMod(Math.floor(cycle / perLevel), levels + 1),
        Math.max(len, 1)
      );
      const zoneLen = len / zones;
      const zoneLevel = (zone: number) => (zones === 1 || ((zone + cycle) & 1) === 0 ? level : 0);
      each((i) => mix(bg, fxColor(i), zoneAvg(i, zoneLen, zoneLen, zones, zoneLevel)));
      break;
    }
    case "Fest Odd Even": {
      const group = 1 + (e.ix >> 4);
      const oddCycle = ((cycle >>> 0) & 1) === 1;
      const level = 1 - (f * e.c1) / 255;
      each((i) => {
        const oddGroup = (Math.floor(i / group) & 1) === 1;
        if (oddGroup === oddCycle) return mix(bg, fxColor(i), level);
        return e.o2 ? mix(bg, second, level) : bg;
      });
      break;
    }
    case "Fest Meteor": {
      if (len <= 1) return staticFrame(out, len, col0);
      const span = e.o2 ? len / 2 : len;
      const head = f * span;
      const size = 1 + (span * e.ix) / 512;
      const tail = 1 + (span * e.c1) / 256;
      const sparkle = e.c2 / 255;
      const headShape: Shape = [
        [0, 1],
        [size, 1]
      ];
      const tailShape: Shape = [
        [size, 1],
        [size + tail, 0]
      ];
      each((i) => {
        const c = i + 0.5;
        const behind = head - (e.o2 ? Math.min(c, len - c) : c);
        const level =
          shapeAvg(headShape, behind - 0.5, behind + 0.5) +
          shapeAvg(tailShape, behind - 0.5, behind + 0.5) * (1 - sparkle * cycleRandom(cycle, i));
        return mix(bg, fxColor(i), level);
      });
      break;
    }
    case "Fest Bounce": {
      if (len <= 1) return staticFrame(out, len, col0);
      const balls = 1 + Math.floor(e.ix / 86);
      const size = 1 + (len * e.c1) / 1024;
      const pos: number[] = [];
      for (let k = 0; k < balls; k++) {
        let u = f * (1 << k);
        u -= Math.floor(u);
        pos.push(((4 * u * (1 - u)) / (1 + 0.6 * k)) * (len - size));
      }
      each((i) => {
        const x = e.o2 ? len - (i + 0.5) : i + 0.5;
        let c = bg;
        for (let k = 0; k < balls; k++)
          c = mix(c, k & 1 ? second : fxColor(i), overlap(x - 0.5, x + 0.5, pos[k], pos[k] + size));
        return c;
      });
      break;
    }
    case "Fest Sinelon": {
      if (len <= 1) return staticFrame(out, len, col0);
      const dots = 1 + Math.floor(e.ix / 64);
      const size = 1 + (len * e.c1) / 1024;
      const trail = (0.25 * e.c2) / 255;
      const span = e.o2 ? len / 2 : len;
      const beams = Array.from({ length: dots }, (_, k) => {
        const at = (t: number) => ((1 - cosApprox(2 * Math.PI * t * (k + 1))) / 2) * (span - size);
        const now = at(f);
        const before = at(f - trail);
        const dir = now >= before ? 1 : -1;
        return { dir, lead: dir > 0 ? now + size : now, tail: Math.abs(now - before) };
      });
      each((i) => {
        const c = i + 0.5;
        const x = e.o2 ? Math.min(c, len - c) : c;
        let col = bg;
        let best = 0;
        beams.forEach((b, k) => {
          const l = beamLevel((b.lead - x) * b.dir, size, b.tail);
          if (l > best) {
            best = l;
            col = mix(bg, k & 1 ? second : fxColor(i), l);
          }
        });
        return col;
      });
      break;
    }
    case "Fest Phaser": {
      const waves = 1 + Math.floor(e.ix / 32);
      const sharp = 1 + e.c1 / 32;
      const t = e.o3 ? -f : f;
      each((i) => {
        let x = (i + 0.5) / len;
        if (e.o2) x = Math.abs(2 * x - 1);
        const wave = (1 + cosApprox(2 * Math.PI * (x * waves - t))) / 2;
        return mix(bg, fxColor(i), Math.pow(wave, sharp));
      });
      break;
    }
    case "Fest Bars": {
      const bars = 2 * (1 + Math.floor(e.ix / 43));
      const u = Math.min(1, f / ((e.c1 + 1) / 256));
      const shift = (cycle & 1) + u * u * (3 - 2 * u);
      const pxWidth = ((e.o2 ? 2 : 1) * bars) / len;
      each((i) => {
        let x = (i + 0.5) / len;
        if (e.o2) x = Math.abs(2 * x - 1);
        const pos = x * bars - shift;
        return mix(col0, second, squareAvg(pos - pxWidth / 2, pos + pxWidth / 2));
      });
      break;
    }
    case "Fest Waves": {
      const layers = 1 + Math.floor(e.ix / 86);
      const depth = e.c1 / 255;
      each((i) => {
        const x = (i + 0.5) / len;
        let level = 0;
        let amount = 0;
        for (let k = 0; k < layers; k++) {
          const dir = k & 1 ? -1 : 1;
          const w = (1 + cosApprox(2 * Math.PI * (x * (1.3 + 0.9 * k) + dir * f * (k + 1)))) / 2;
          level = Math.max(level, w); // the highest layer: crests at full brightness
          if (k === 1 || layers === 1) amount = w;
        }
        return mix(bg, mix(col0, second, amount), 1 - depth + depth * level);
      });
      break;
    }
    case "Fest Noise": {
      const scale = 0.02 + e.ix / 640;
      const contrast = e.c1 / 128;
      const t = (cycle & 0xff) + f;
      each((i) => {
        const n = valueNoise(i * scale, t);
        const hue = valueNoise(i * scale * 0.5 + 100, t * 0.5);
        return mix(bg, mix(col0, second, hue), clamp01((n - 0.5) * contrast + 0.5));
      });
      break;
    }
    case "Fest Fire": {
      if (len <= 1) return staticFrame(out, len, col0);
      const t = (cycle & 0xff) + f;
      const height = 0.2 + (0.8 * e.ix) / 255;
      const flare = ((1 - f) * (1 - f) * e.c1) / 255;
      each((i) => {
        const x = e.o2 ? 1 - (i + 0.5) / len : (i + 0.5) / len;
        const n = valueNoise(x * 8 - t * 2, t * 1.5);
        const heat = clamp01(n * 1.2 - x / (height + 0.6 * flare) + 0.5 * flare);
        return heat < 0.5 ? mix(bg, col0, 2 * heat) : mix(col0, second, 2 * heat - 1);
      });
      break;
    }
    case "Fest Heartbeat": {
      const decayLen = 0.05 + 0.4 * (1 - e.ix / 255);
      const pulse = (t: number) => {
        if (t < 0) return 0;
        const v = Math.max(0, 1 - t / decayLen);
        return v * v;
      };
      // the first frame of a cycle is the beat, full (a short pulse never falls between frames)
      fillLevel(newCycle ? 1 : Math.max(pulse(f), (e.c1 / 255) * pulse(f - 0.25)));
      break;
    }
    case "Fest Lightning": {
      const flashes = 1 + Math.floor(e.ix / 86);
      const zone = 0.1 + (0.9 * e.c1) / 255;
      const FLASH = 0.06;
      let from = 1;
      let to = 0;
      for (let j = 0; j < flashes; j++) {
        const start = j ? 0.15 + 0.6 * cycleRandom(cycle, 3 * j) : 0;
        if (f < start || f >= start + FLASH) continue;
        const u = (f - start) / FLASH;
        if (u > 0.35 && u < 0.55) continue;
        const at = cycleRandom(cycle, 3 * j + 1) * (1 - zone);
        from = Math.min(from, at);
        to = Math.max(to, at + zone);
      }
      each((i) => mix(bg, fxColor(i), overlap(i, i + 1, from * len, to * len)));
      break;
    }
    case "Fest Meter": {
      if (len <= 1) return staticFrame(out, len, col0);
      const pulse = (((1 - f) * (1 - f) * e.c2) / 255) * 0.3;
      const fill = Math.min(1, e.ix / 255 + pulse);
      const span = e.o2 ? len / 2 : len;
      const soft = 0.5 + (span * e.c1) / 512;
      each((i) => {
        const pos = e.o2 ? Math.abs(i + 0.5 - len / 2) : i + 0.5;
        return mix(bg, fxColor(i), softEdge(fill * span - pos, soft));
      });
      break;
    }
    // "Beat" effects: looks of stock WLED effects as functions of the cycle position
    case "Beat Blink":
      fillLevel(f < e.ix / 256 ? 1 : 0, beatColor);
      break;
    case "Beat Strobe":
      fillLevel(strobeLevel(8, 0), beatColor);
      break;
    case "Beat Breathe":
      fillLevel(0.12 + 0.88 * (0.5 - 0.5 * cosApprox(2 * Math.PI * f)), beatColor);
      break;
    case "Beat Fade":
      fillLevel(tri(f), beatColor);
      break;
    case "Beat Colorloop": {
      const c = mix(hueColor(f), WHITE, Math.max(0, (128 - e.ix) / 128));
      each(() => c);
      break;
    }
    case "Beat Rainbow": {
      const reps = 0.5 * Math.pow(2, e.ix / 64);
      each((i) => hueColor(((i + 0.5) / len) * reps + f));
      break;
    }
    case "Beat Running": {
      const waves = 1 + Math.floor(e.ix / 32);
      each((i) =>
        mix(bg, beatColor(i), 0.5 + 0.5 * sinApprox(2 * Math.PI * (((i + 0.5) / len) * waves - f)))
      );
      break;
    }
    case "Beat Running Dual": {
      const waves = 1 + Math.floor(e.ix / 32);
      each((i) => {
        const x = (i + 0.5) / len;
        const a = 0.5 + 0.5 * sinApprox(2 * Math.PI * (x * waves - f));
        const b = 0.5 + 0.5 * sinApprox(2 * Math.PI * (x * waves + f));
        return screen(mix(bg, col0, a), mix(BLACK, col2, b));
      });
      break;
    }
    case "Beat Chase": {
      const width = 1 + (len * e.ix) / 512;
      const head = f * len;
      each((i) => {
        let a = 0;
        let b = 0;
        for (let wrap = -1; wrap <= 1; wrap++) {
          const lo = i + wrap * len;
          a += overlap(lo, lo + 1, head - width, head);
          b += overlap(lo, lo + 1, head - 2 * width, head - width);
        }
        return mix(mix(bg, col2, b), beatColor(i), a);
      });
      break;
    }
    case "Beat Scan":
    case "Beat Scan Dual": {
      const dual = name === "Beat Scan Dual";
      const dots = 1 + Math.floor(e.ix / 64);
      const size = Math.max(1, len / 32);
      const span = (dual ? len / 2 : len) - size;
      const base = e.o2 ? BLACK : bg;
      each((i) => {
        const c = i + 0.5;
        const x = dual ? Math.min(c, len - c) : c;
        let level = 0;
        for (let k = 0; k < dots; k++) {
          const pos = tri((f + k / dots) % 1) * span;
          level = Math.max(level, overlap(x - 0.5, x + 0.5, pos, pos + size));
        }
        return mix(base, beatColor(i), level);
      });
      break;
    }
    case "Beat Wipe": {
      const from = f < 0.5 ? 0 : (2 * f - 1) * len;
      const to = f < 0.5 ? 2 * f * len : len;
      each((i) => mix(bg, beatColor(i), overlap(i, i + 1, from, to)));
      break;
    }
    case "Beat Sweep": {
      const to = tri(f) * len;
      each((i) => mix(bg, beatColor(i), overlap(i, i + 1, 0, to)));
      break;
    }
    case "Beat Tri Wipe": {
      const u = f * 3;
      const k = Math.min(Math.floor(u), 2);
      const colors = e.col as unknown as Rgb[];
      const under = colors[k];
      const over = colors[(k + 1) % 3];
      const to = (u - k) * len;
      each((i) => mix(under, over, overlap(i, i + 1, 0, to)));
      break;
    }
    case "Beat Theater": {
      const gap = 2 + Math.floor(e.ix / 16);
      const step = cycleMod(cycle, gap);
      each((i) => ((i + step) % gap === 0 ? beatColor(i) : bg));
      break;
    }
    case "Beat Dynamic": {
      const amount = e.o1 ? f * f * (3 - 2 * f) : 1;
      each((i) => {
        const now = hueColor(cycleRandom(cycle, i));
        return amount < 1 ? mix(hueColor(cycleRandom(cycle - 1, i)), now, amount) : now;
      });
      break;
    }
    // effects with several moving parts: melodies, build-ups and drops, ambient
    case "Fest Chase Sparkle": {
      if (len <= 1) return staticFrame(out, len, col0);
      const width = 1 + (len * e.ix) / 1024;
      const trail = 1 + (len * e.c2) / 256;
      const density = e.c1 / 255;
      const head = f * len;
      each((i) => {
        const c = i + 0.5;
        const lastLap = c > head;
        const behind = lastLap ? head - c + len : head - c;
        const band = Math.max(beamLevel(behind, width, 1), beamLevel(behind - len, width, 1));
        const u = (behind - width) / trail;
        const lap = lastLap ? cycle - 1 : cycle;
        let sparkle = 0;
        if (u >= 0 && u < 1 && cycleRandom(lap, i) < density)
          sparkle =
            (1 - u) * (0.5 + 0.5 * cosApprox(2 * Math.PI * (u * 4 + cycleRandom(lap, i + 7919))));
        return mix(mix(bg, second, sparkle), fxColor(i), band);
      });
      break;
    }
    case "Fest Counter Waves": {
      const waves = 1 + Math.floor(e.ix / 32);
      const sharp = 1 + e.c1 / 32;
      const highlight = e.c2 / 255;
      each((i) => {
        const x = (i + 0.5) / len;
        const a = Math.pow(0.5 + 0.5 * cosApprox(2 * Math.PI * (x * waves - f)), sharp);
        const b = Math.pow(0.5 + 0.5 * cosApprox(2 * Math.PI * (x * waves + f)), sharp);
        return mix(addLight(mix(bg, col0, a), second, b), WHITE, a * b * highlight);
      });
      break;
    }
    case "Fest Beam Burst": {
      if (len <= 1) return staticFrame(out, len, col0);
      const span = e.o2 ? len / 2 : len;
      const travel = (e.c1 + 1) / 256;
      const width = 1 + (span * e.ix) / 512;
      each((i) => {
        const c = i + 0.5;
        const x = e.o2 ? Math.min(c, len - c) : c;
        if (f < travel) {
          const u = f / travel;
          const head = u * u * (span + width);
          return mix(bg, fxColor(i), beamLevel(head - x, width, span * 0.25) * clamp01(x + 0.5));
        }
        const u = (f - travel) / Math.max(1e-3, 1 - travel);
        const radius = 0.5 + u * span * (0.1 + (0.9 * e.c2) / 255);
        return mix(bg, second, softEdge(radius - (span - x), 2) * (1 - u) * (1 - u));
      });
      break;
    }
    case "Fest Note Dots": {
      const memory = 1 + Math.floor(e.c1 / 32);
      const r = 1 + (len * e.ix) / 1024;
      const dots = Array.from({ length: memory }, (_, k) => {
        const cyc = cycle - k;
        const fade = Math.max(0, 1 - (k + f) / memory);
        return {
          level: fade * fade,
          pos: cycleRandom(cyc, 1) * len,
          color: spreadColor(cycleRandom(cyc, 2) * 256)
        };
      });
      each((i) =>
        dots.reduce((col, d) => addLight(col, d.color, dotLevel(i + 0.5 - d.pos, r) * d.level), bg)
      );
      break;
    }
    case "Fest Note Build": {
      const steps = Math.min(Math.max(2, e.c3), Math.min(MAX_RANDOM_ZONES, Math.max(len, 2)));
      const zoneLen = len / steps;
      const litLen = (zoneLen * (e.ix + 1)) / 256;
      const fadeAmount = e.c1 / 255;
      const g = ((cycle % steps) + steps) % steps;
      const phrase = (cycle - g) / steps;
      const order = e.o2 ? zoneOrder(phrase, steps) : Array.from({ length: steps }, (_, k) => k);
      const zoneLevel = new Array<number>(steps).fill(0);
      const zoneStep = new Array<number>(steps).fill(-1);
      for (let k = 0; k <= g; k++) {
        zoneLevel[order[k]] = 1 - (fadeAmount * (g - k + f)) / steps;
        zoneStep[order[k]] = k;
      }
      each((i) => {
        let col = bg;
        const z0 = Math.floor(i / zoneLen);
        const z1 = Math.min(Math.floor((i + 1) / zoneLen), steps - 1);
        for (let z = z0; z <= z1 && z < steps; z++) {
          if (zoneStep[z] < 0) continue;
          const cov = overlap(i, i + 1, z * zoneLen, z * zoneLen + litLen);
          const c = e.o1 ? spreadColor((zoneStep[z] * 256) / steps) : col0;
          col = mix(col, c, cov * zoneLevel[z]);
        }
        return col;
      });
      break;
    }
    case "Fest Note Ripples": {
      if (len <= 1) return staticFrame(out, len, col0);
      const memory = 1 + Math.floor(e.c1 / 64);
      const width = 1 + (len * e.ix) / 1024;
      const reach = len * (0.1 + (0.9 * e.c2) / 255);
      const ring: Shape = [
        [-width, 0],
        [-0.5, 1],
        [0.5, 1],
        [width, 0]
      ];
      const rings = Array.from({ length: memory }, (_, k) => {
        const cyc = cycle - k;
        const age = (k + f) / memory;
        return {
          center: cycleRandom(cyc, 3) * len,
          radius: age * reach,
          level: (1 - age) * (1 - age),
          color: spreadColor(cycleRandom(cyc, 4) * 256)
        };
      });
      each((i) =>
        rings.reduce((col, r) => {
          const s = Math.abs(i + 0.5 - r.center) - r.radius;
          return addLight(col, r.color, shapeAvg(ring, s - 0.5, s + 0.5) * r.level);
        }, bg)
      );
      break;
    }
    case "Fest Riser Strobe": {
      const rate0 = 1 + Math.floor(e.c1 / 16);
      const lnA = (1 + e.ix / 32) * 0.693147;
      const flashes = (rate0 * (Math.exp(lnA * f) - 1)) / lnA;
      const on = flashes - Math.floor(flashes) < (e.c2 + 1) / 256 ? 1 : 0;
      fillLevel(on * (0.25 + 0.75 * f));
      break;
    }
    case "Fest Collide": {
      if (len <= 1) return staticFrame(out, len, col0);
      const half = len / 2;
      const burst = (e.c1 + 1) / 256;
      const width = 1 + (half * e.ix) / 512;
      each((i) => {
        const c = i + 0.5;
        const x = Math.min(c, len - c);
        if (f < burst) {
          const u = f / burst;
          const ring = softEdge(u * half - (half - x), 3);
          return mix(bg, second, Math.max(clamp01(1 - 4 * u), ring) * (1 - u) * (1 - u));
        }
        const u = (f - burst) / Math.max(1e-3, 1 - burst);
        return mix(
          bg,
          fxColor(i),
          beamLevel(u * u * half - x, width, half * 0.3) * clamp01(x + 0.5)
        );
      });
      break;
    }
    case "Fest Shake Fill": {
      if (len <= 1) return staticFrame(out, len, col0);
      const t = (cycle & 0x7f) + f;
      const span = e.o2 ? len / 2 : len;
      const shake = (e.c1 / 255) * span * 0.15 * f * f;
      const edge = f * span + shake * 2 * (valueNoise(t * 32, 3) - 0.5);
      const flicker = 1 - (e.c2 / 255) * f * f * valueNoise(t * 64, 9);
      const soft = 0.5 + (span * e.ix) / 512;
      each((i) => {
        const pos = e.o2 ? Math.abs(i + 0.5 - len / 2) : i + 0.5;
        return mix(bg, fxColor(i), softEdge(edge - pos, soft) * flicker);
      });
      break;
    }
    case "Fest Aurora": {
      const t = (cycle & 0xff) + f; // t/2 needs 256 cycles for whole noise periods
      const scale = 1 + e.ix / 32;
      const shimmer = e.c1 / 255;
      each((i) => {
        const x = (i + 0.5) / len;
        const s = clamp01((valueNoise(x * scale + t, t * 0.5) - 0.3) / 0.45);
        const curtain = s * s * (3 - 2 * s);
        const ripple = 1 - shimmer * valueNoise(x * scale * 6 - t * 2, t * 3);
        return mix(bg, spreadColor(valueNoise(x * scale * 0.7 + 40, t) * 256), curtain * ripple);
      });
      break;
    }
    case "Fest Plasma": {
      const k = 0.5 + e.ix / 64;
      const contrast = e.c1 / 255;
      each((i) => {
        const x = (i + 0.5) / len;
        const v =
          (sinApprox(2 * Math.PI * (x * k - f)) +
            sinApprox(2 * Math.PI * (x * k * 1.7 + 2 * f)) +
            sinApprox(2 * Math.PI * (x * k * 0.6 + f + 0.25))) /
          3;
        return mix(bg, spreadColor((0.5 + 0.5 * v) * 256), 1 - contrast * (0.5 - 0.5 * v));
      });
      break;
    }
    case "Fest Drift": {
      const t = (cycle & 15) + f;
      const count = 1 + Math.floor(e.c1 / 8);
      const r = 1 + (len * e.ix) / 512;
      const particles = Array.from({ length: count }, (_, k) => {
        const h = hashInt((Math.imul(k, 2654435761 | 0) + 12345) >>> 0);
        const laps = ((1 + (h & 3)) / 16) * (h & 4 ? -1 : 1);
        const p = ((h >>> 8) & 0xffff) / 65536 + laps * t;
        return {
          pos: (p - Math.floor(p)) * len,
          pulse:
            0.6 +
            0.4 * sinApprox(2 * Math.PI * (f * (1 + ((h >>> 3) & 1)) + ((h >>> 24) & 0xff) / 256)),
          color: spreadColor((h >>> 16) & 0xff)
        };
      });
      each((i) =>
        particles.reduce((col, p) => {
          let dist = Math.abs(i + 0.5 - p.pos);
          dist = Math.min(dist, len - dist);
          return dist < r
            ? addLight(col, p.color, (0.5 + 0.5 * cosApprox((Math.PI * dist) / r)) * p.pulse)
            : col;
        }, bg)
      );
      break;
    }
    case "Fest Gradient": {
      // ix/1024 turns per cycle: whole turns every 1024 cycles, so the wrap is seamless
      const offset = (((cycle & 1023) + f) * e.ix) / 1024;
      const turns = 0.5 + e.c2 / 128;
      const level = 1 - (e.c1 / 255) * breath(f);
      each((i) => {
        let x = (i + 0.5) / len;
        if (e.o2) x = Math.abs(2 * x - 1);
        return mix(bg, spreadColor((x * turns + offset) * 256), level);
      });
      break;
    }
    case "Fest Glow": {
      const t = (cycle & 0x7f) + f;
      const b = breath(f);
      const flicker = 1 - (e.c1 / 255) * 0.5 * valueNoise(t * 8, 5);
      const level = (1 - (e.ix / 255) * b) * flicker;
      const shift = (e.c2 / 255) * b;
      each((i) => mix(bg, mix(fxColor(i), second, shift), level));
      break;
    }
    case "Fest Hit Hold": {
      const hit = strobeLevel(e.ix, e.c2);
      const hold = e.c1 / 255;
      each((i) => mix(mix(bg, fxColor(i), hold), second, hit));
      break;
    }
    case "Fest Accent": {
      const every = Math.min(Math.max(e.c3, 1), 16);
      const accent = ((cycle % every) + every) % every === 0;
      const level = Math.pow(1 - f, 1 + Math.floor(e.ix / 16));
      const beatLevel = e.c1 / 255;
      each((i) => (accent ? mix(bg, second, level) : mix(bg, fxColor(i), level * beatLevel)));
      break;
    }
    case "Fest Sparkle Base": {
      const density = e.ix / 510;
      const sparkLen = 0.05 + (e.c1 / 255) * 0.95;
      const base = e.c2 / 255;
      each((i) => {
        const under = mix(bg, fxColor(i), base);
        let level = 0;
        if (cycleRandom(cycle, i) < density) {
          // a quick rise over the first tenth, then a fade, all inside the cycle
          const s = (f - cycleRandom(cycle, i + 7919) * (1 - sparkLen)) / sparkLen;
          if (s >= 0 && s <= 1) level = s < 0.1 ? s / 0.1 : (1 - s) / 0.9;
        }
        return mix(under, second, level);
      });
      break;
    }
    case "Fest Shimmer": {
      const t = (cycle & 0x7f) + f;
      const amount = e.ix / 255;
      const scale = 1 + e.c1 / 16;
      const shift = e.c2 / 255;
      each((i) => {
        const x = (i + 0.5) / len;
        const level = 1 - amount * valueNoise(x * scale - t, t * 2);
        const c = mix(fxColor(i), second, shift * valueNoise(x * scale * 0.5 + 50, t));
        return mix(bg, c, level);
      });
      break;
    }
    case "Fest Gradient Flip": {
      if (len <= 1) return staticFrame(out, len, col0);
      const sharp = 1 + e.ix / 4;
      const fade = e.c1 / 256;
      const k = fade > 0 ? clamp01(f / fade) : 1;
      const flipped = (cycle & 1) === 1;
      each((i) => {
        const c = i + 0.5;
        // how much of B: a ramp across the middle (mirror: across the quarter points)
        const g = e.o2
          ? softEdge(Math.abs(c - len / 2) - len / 4, len / 2 / sharp)
          : softEdge(c - len / 2, len / sharp);
        const now = flipped ? 1 - g : g;
        return mix(col0, second, 1 - now + (2 * now - 1) * k);
      });
      break;
    }
    case "Fest Hue Drift": {
      // ix/1024 turns per cycle: whole turns every 1024 cycles, so the wrap is seamless
      const turn = (((cycle & 1023) + f) * e.ix) / 1024;
      const spread = e.c1 / 255;
      const level = 1 - (e.c2 / 255) * (1 - (1 - f) * (1 - f));
      each((i) => {
        const x = (i + 0.5) / len;
        const u = turn + spread * x;
        return mix(bg, rotateHue(fxColor(i), 2 * Math.PI * (u - Math.floor(u))), level);
      });
      break;
    }
    case "Fest Spotlight": {
      const half = 0.5 + (len * e.ix) / 512;
      const soft = 0.5 + (len * e.c1) / 256;
      const center = (len * e.c2) / 255;
      const pulse = beatPulse(f, e.c3 / 31);
      each((i) => mix(bg, fxColor(i), softEdge(half - Math.abs(i + 0.5 - center), soft) * pulse));
      break;
    }
    case "Fest Ends": {
      const reach = (len * e.ix) / 512;
      const soft = 0.5 + (len * e.c1) / 512;
      const pulse = beatPulse(f, e.c3 / 31);
      each((i) => {
        const c = i + 0.5;
        const level =
          Math.max(softEdge(reach - c, soft), softEdge(reach - (len - c), soft)) * pulse;
        return mix(bg, c < len / 2 ? fxColor(i) : second, level);
      });
      break;
    }
    case "Fest Stripes": {
      const period = len / (2 + Math.floor(e.ix / 8));
      const lit = (period * (e.c1 + 1)) / 256;
      const soft = 0.5 + (period * e.c2) / 256;
      const pulse = beatPulse(f, e.c3 / 31);
      const gap = e.o2 ? second : bg;
      each((i) => {
        // distance to the nearest stripe's middle
        const u = i + 0.5 - lit / 2 + period / 2;
        const q = u - Math.floor(u / period) * period - period / 2;
        return mix(gap, fxColor(i), softEdge(lit / 2 - Math.abs(q), soft) * pulse);
      });
      break;
    }
    case "Fest White Hit": {
      const hit = Math.pow(1 - f, 1 + Math.floor(e.c1 / 16));
      const white = (e.ix / 255) * hit;
      const base = e.c2 / 255;
      const level = base + (1 - base) * hit;
      each((i) => mix(bg, mix(fxColor(i), WHITE, white), level));
      break;
    }
    case "Fest Negative": {
      const fade = e.ix / 256;
      const k = fade > 0 ? clamp01(f / fade) : 1;
      const neg = cycle & 1 ? k : 1 - k;
      each((i) => {
        const c = fxColor(i);
        return mix(c, [255 - c[0], 255 - c[1], 255 - c[2]], neg);
      });
      break;
    }
    case "Fest Blackout": {
      const lit = 1 - e.ix / 256;
      const hit = e.c1 / 255;
      const u = 1 - f / lit;
      fillLevel(f < lit ? 1 - hit + hit * u * u * u : 0);
      break;
    }
    case "Fest Stutter": {
      const rate0 = 1 + Math.floor(e.c1 / 16);
      const lnA = (1 + e.ix / 32) * 0.693147;
      const chops = (rate0 * (Math.exp(lnA * f) - 1)) / lnA;
      fillLevel(chops - Math.floor(chops) < 1 - (e.c2 + 1) / 256 ? 1 : 0);
      break;
    }
    default: {
      const story = storyAt(name, e, len, cycle, f);
      if (story) {
        if (len <= 1) return staticFrame(out, len, col0);
        each((i) => {
          const [a, b] = story((i + 0.5) / len);
          return addLight(addLight(bg, col0, clamp01(a)), second, clamp01(b));
        });
        break;
      }
      // a look effect: the recipe engine (C++ composeLook() in fest_looks.h)
      const look = lookRecipe(name);
      if (!look) return null;
      if (len <= 1) return staticFrame(out, len, col0);
      const span = look.frame === "STRIP" ? len : len / 2;
      const size = 1 + (span * e.ix) / 512;
      const tail = (span * e.c1) / 256;
      const soft = 0.5 + tail * 0.25;
      const amount = e.c2 / 255;
      const n = Math.min(Math.max(e.c3, 1), MAX_LOOK_COPIES);
      const t = (cycle & 0x7f) + f;
      const together = look.motion === "FIXED" || look.motion === "JUMP";
      const copies = Array.from({ length: n }, (_, k) => {
        const u = together ? f : (((f + k / n) % 1) + 1) % 1;
        let { pos, dir } = lookMotion(look.motion, u);
        if (look.motion === "FIXED") pos = (k + 0.5) / n;
        if (look.motion === "JUMP") pos = cycleRandom(cycle, 31 * k + 5);
        return { head: pos * span, dir, level: lookEnvelope(look.env, u), u };
      });
      each((i) => {
        const c = i + 0.5;
        const x =
          look.frame === "STRIP"
            ? c
            : look.frame === "ENDS"
              ? Math.min(c, len - c)
              : Math.abs(c - len / 2);
        let col = bg;
        copies.forEach((cp, k) => {
          if (cp.level <= 0) return;
          let l: number;
          switch (look.shape) {
            case "BEAM":
              l = beamLevel((cp.head - x) * cp.dir, size, tail);
              break;
            case "DOT":
              l = dotLevel(x - cp.head, size);
              break;
            case "BAR":
              l = softEdge(size * 0.5 - Math.abs(x - cp.head), soft);
              break;
            case "FILL":
              l = softEdge(cp.head - x, soft);
              break;
            case "WAVE":
              l = Math.pow(
                0.5 + 0.5 * cosApprox(2 * Math.PI * ((x / span) * (1 + e.ix / 64) - cp.u)),
                1 + amount * 7
              );
              break;
            case "SPARK":
              l = cycleRandom(cycle, i * 7 + k) < 0.05 + amount * 0.45 ? 1 : 0;
              break;
            default:
              l = clamp01(
                (valueNoise(x * (0.02 + e.ix / 640) + 50 * k, t * (k + 1)) - 0.5) *
                  (1 + amount * 3) +
                  0.5
              );
          }
          if (l <= 0) return;
          const cc =
            look.color === "ALTERNATE"
              ? k & 1
                ? second
                : col0
              : look.color === "ALONG"
                ? spreadColor((x / span) * 256)
                : look.color === "PER_COPY"
                  ? spreadColor((k * 256) / n)
                  : look.color === "PER_CYCLE"
                    ? spreadColor(((Math.imul(cycle, 67) >>> 0) & 0xff) + (k * 256) / n)
                    : fxColor(i);
          col = addLight(col, cc, l * cp.level);
        });
        return col;
      });
    }
  }
  return out;
}

/** The whole strip in one color (single-pixel strips of moving effects). */
function staticFrame(out: Uint8Array, len: number, color: Rgb): Uint8Array {
  for (let i = 0; i < len; i++) out.set(color.map(Math.round), i * 3);
  return out;
}

/** Most zones of Random Zones / Note Build (as MAX_RANDOM_ZONES in the firmware). */
const MAX_RANDOM_ZONES = 33;

/** The noise lattice repeats every NOISE_PERIOD in both directions (as in the firmware). */
const NOISE_PERIOD = 128;

/** Value noise 0..1 at (x, y), the same field as the C++ valueNoise(). */
function latticeValue(x: number, y: number): number {
  x &= NOISE_PERIOD - 1;
  y &= NOISE_PERIOD - 1;
  return (hashInt((Math.imul(x, 73856093) ^ Math.imul(y, 19349663)) >>> 0) & 0xffff) / 65535;
}
function valueNoise(x: number, y: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = latticeValue(x0, y0) + (latticeValue(x0 + 1, y0) - latticeValue(x0, y0)) * sx;
  const b =
    latticeValue(x0, y0 + 1) + (latticeValue(x0 + 1, y0 + 1) - latticeValue(x0, y0 + 1)) * sx;
  return a + (b - a) * sy;
}

/** 0..1 pseudo-random value of (cycle, i), the same as the C++ cycleRandom(). */
function cycleRandom(cycle: number, i: number): number {
  return (
    (hashInt((Math.imul(cycle, 2654435761 | 0) ^ Math.imul(i, 0x9e3779b9 | 0)) >>> 0) & 0xffff) /
    65535
  );
}

/** Shuffled zone order of run `block` (same Fisher-Yates as the C++ zoneOrder()). */
function zoneOrder(block: number, zones: number): number[] {
  const order = Array.from({ length: zones }, (_, i) => i);
  const seed = Math.imul(block, 2654435761 | 0) >>> 0;
  for (let i = zones - 1; i > 0; i--) {
    const j = hashInt((seed ^ Math.imul(i, 0x9e3779b9 | 0)) >>> 0) % (i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

/**
 * Zone lit in a cycle by Random Zones (same as the C++ randomZone()): each run of
 * `zones` cycles is a shuffle of all zones, never starting with the zone the
 * previous run ended on.
 */
function randomZone(cycle: number, k: number, zones: number): number {
  // two zones: no repeat means taking turns (the swap below would undo the previous run's)
  if (zones === 2) return (cycle + k) & 1;
  const block = Math.floor(cycle / zones);
  const idx = cycle - block * zones;
  const order = zoneOrder(block, zones);
  const prev = zoneOrder(block - 1, zones);
  if (zones >= 2 && order[0] === prev[zones - 1]) [order[0], order[1]] = [order[1], order[0]];
  return order[(idx + k) % zones];
}

/** Palette definition as served by WLED `/json/palx`: gradient stops or color-slot keywords. */
export type PaletteDef = (number[] | string)[];

const COLORS_ONLY = 5;
/** Position of the device's last (16th) palette entry; from there it blends back to the first. */
const LAST_ENTRY = 240;

/**
 * Build a 256-entry lookup from a `/json/palx` definition. Palette 0 means
 * "use the effect color" in WLED's color_from_palette(), so it returns null.
 * Keywords: "c1".."c3" = segment colors, "r" = random (shown as a rainbow).
 */
export function paletteLut(
  id: number,
  def: PaletteDef | undefined,
  colors: WledEffect["col"]
): PaletteLut {
  if (id === 0 || !def || def.length === 0) return null;
  // "* Colors Only": the device leaves out a black color 3
  if (id === COLORS_ONLY && !colors[2].some(Boolean))
    def = [..."1111111122222222"].map((n) => `c${n}`);
  const stops: { pos: number; c: Rgb }[] = [];
  const keywords = def.every((d) => typeof d === "string");
  def.forEach((d, k) => {
    if (Array.isArray(d)) stops.push({ pos: Math.min(LAST_ENTRY, d[0]), c: [d[1], d[2], d[3]] });
    else {
      const pos = keywords && def.length > 1 ? Math.round((k * LAST_ENTRY) / (def.length - 1)) : 0;
      const slot = d === "c2" ? 1 : d === "c3" ? 2 : 0;
      const c: Rgb =
        d === "r" ? hsvToRgb((k * 255) / def.length) : (colors[slot] as unknown as Rgb);
      stops.push({ pos, c });
    }
  });
  stops.sort((a, b) => a.pos - b.pos);
  stops.push({ pos: 256, c: stops[0].c });
  const lut = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    let j = 0;
    while (j < stops.length - 1 && stops[j + 1].pos < i) j++;
    const a = stops[j];
    const b = stops[Math.min(j + 1, stops.length - 1)];
    const t = b.pos > a.pos ? Math.min(1, Math.max(0, (i - a.pos) / (b.pos - a.pos))) : 0;
    const c = mix(a.c, b.c, t);
    lut[i * 3] = c[0];
    lut[i * 3 + 1] = c[1];
    lut[i * 3 + 2] = c[2];
  }
  return lut;
}

function hsvToRgb(hue255: number): Rgb {
  const h = (hue255 / 255) * 6;
  const x = 255 * (1 - Math.abs((h % 2) - 1));
  const seg = Math.floor(h) % 6;
  return (
    [
      [255, x, 0],
      [x, 255, 0],
      [0, 255, x],
      [0, x, 255],
      [x, 0, 255],
      [255, 0, x]
    ] as Rgb[]
  )[seg];
}

/** Results of canRenderInApp per effect name (the answer never changes). */
const renderable = new Map<string, boolean>();

/**
 * Whether the app can draw this device effect (previews, Stage view). A festival_fx
 * ("Fest …") effect the app doesn't know means the strip runs different firmware
 * than the app was built with; stock WLED effects aren't drawn and aren't expected to be.
 */
export function canRenderInApp(name: string): boolean {
  if (!name.startsWith("Fest ")) return true;
  let known = renderable.get(name);
  if (known === undefined) {
    known =
      renderFest({
        name,
        effect: DEFAULT_WLED_EFFECT,
        len: 8,
        cycle: 0,
        frac: 0,
        palette: null,
        newCycle: true
      }) !== null;
    renderable.set(name, known);
  }
  return known;
}
