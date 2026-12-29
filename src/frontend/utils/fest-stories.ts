import type { WledEffect } from "@backend/nest/features/led/led.types";
import { sinApprox } from "./fest-looks";

/**
 * The story effects (C++: festival_fx/fest_stories.h, keep in step): looks that tell something over
 * several beats. Each is a function of the place on the strip alone, prepared once per frame, that gives
 * the light of the two colors there. So one can be fed into another: the second half of STORIES
 * combines the first. No memory: a story can start anywhere in a song.
 */
interface Frame {
  cycle: number;
  /** Position in the cycle, 0..1. */
  f: number;
  /** Width of one LED (the strip is 1 wide): nothing gets narrower, or it would flicker between LEDs. */
  px: number;
  /** The sliders, 0..1. */
  ix: number;
  c1: number;
  c2: number;
}
/** Light of color A and color B, 0..1 (more is cut off). */
type Duo = [number, number];
/** The light at place x (0..1). */
type Place = (x: number) => Duo;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (v: number) => {
  const u = clamp01(v);
  return u * u * (3 - 2 * u);
};
/** Sine of t turns. */
const turn = (t: number) => sinApprox(2 * Math.PI * t);
const mod = (cycle: number, n: number) => ((cycle % n) + n) % n;
/** A fixed "random" number 0..1 for n (0..255). */
const pick = (n: number) => ((n * 151 + 57) % 256) / 256;
/** A soft dot reaching w each side, d away from its middle. */
const dot = (d: number, w: number) => {
  const q = 1 - (d / w) * (d / w);
  return q > 0 ? q * q : 0;
};
/** A tail of length w behind a head; the head's edge is one LED (px) wide. */
const tail = (behind: number, w: number, px: number) => {
  if (behind <= -px || behind >= w) return 0;
  if (behind < 0) return 1 + behind / px;
  const q = 1 - behind / w;
  return q * q;
};
/** How much of a pattern shows with `turns` waves to an LED: too fine for the LEDs it would only flicker. */
const seen = (turns: number) => clamp01(2 - 4 * turns);
/** Fades from 1 at 0 to nothing at u = 1, fast first. */
const dying = (u: number) => {
  const q = clamp01(1 - u);
  return q * q * q;
};

/** Where the beams of Crash meet, cycle by cycle, up to `wander` off the middle. */
const meeting = (cycle: number, wander: number) =>
  0.5 + [0, -0.4, 0.4, -0.15][mod(cycle, 4)] * wander;

/** Two beams race in from the ends, meet on the beat and burst out in each other's color. */
function crash({ cycle, f, px, ix, c1, c2 }: Frame): Place {
  const at = meeting(cycle, c2);
  const next = meeting(cycle + 1, c2);
  const w = Math.max(0.03 + 0.2 * ix, 2 * px);
  const flash = dying(f / (0.3 + 0.7 * c1));
  const run = 0.8 * (1 - (1 - f) * (1 - f));
  const burst = (0.3 + 0.7 * c1) * (1 - 0.7 * f);
  const u = clamp01((f - 0.3) / 0.7);
  const on = smooth(u * 4);
  const left = u * u * next;
  const right = 1 - u * u * (1 - next);
  return (x) => {
    const isLeft = x < at;
    const from = Math.abs(x - at);
    const lit =
      burst * dot(from - run * (isLeft ? at : 1 - at), w) + flash * dot(from, 0.12 + 1.2 * w);
    return [
      on * tail(left - x, 3 * w, px) + (isLeft ? 0 : lit),
      on * tail(x - right, 3 * w, px) + (isLeft ? lit : 0)
    ];
  };
}

const BALLS = 6;
/** Newton's cradle: the outer balls swing out in turn and knock the row on the beat. */
function cradle({ cycle, f, px, ix, c1, c2 }: Frame): Place {
  const gap = 0.045 + 0.05 * ix;
  const w = Math.max(gap * 0.85, 1.5 * px);
  const first = 0.5 - (gap * (BALLS - 1)) / 2;
  const last = 1 - first;
  const out = 4 * f * (1 - f) * (0.3 + 0.7 * c1) * (first - w / 2);
  const rightSwings = mod(cycle, 2) === 0;
  const row = 0.25 + 0.75 * c2;
  // the knock runs through the row to the ball that flies off
  const u = clamp01(f / 0.25);
  const knock = rightSwings ? first + (last - first) * u : last - (last - first) * u;
  const hit = dying(f / 0.4);
  return (x) => {
    let a = hit * dot(x - knock, 1.6 * gap);
    for (let j = 1; j < BALLS - 1; j++) a += row * dot(x - first - j * gap, w);
    const l = x - first + (rightSwings ? 0 : out);
    const r = x - last - (rightSwings ? out : 0);
    return [a, dot(l, w) + dot(r, w)];
  };
}

/** Light of one hit `age` cycles ago at `at`, answered left and right every half cycle, wider and softer. */
function echoOf(age: number, at: number, { px, ix, c1, c2 }: Frame): Place {
  const step = 0.06 + 0.16 * c1;
  const rings: { d: number; w: number; level: number }[] = [];
  for (let j = 0; j < 4; j++) {
    const a = age - j * 0.5;
    if (a < 0) break;
    const level = (j ? 0.6 - 0.12 * j : 1) * dying(a / (0.7 + 1.5 * c2));
    rings.push({ d: j * step, w: Math.max(0.05 + 0.16 * ix + 0.03 * j, 1.5 * px), level });
  }
  return (x) => {
    const duo: Duo = [0, 0];
    rings.forEach(({ d, w, level }, j) => {
      const off = Math.abs(x - at);
      duo[j & 1] += level * (j ? dot(off - d, w) : dot(off, w));
    });
    return duo;
  };
}

const sum =
  (...parts: Place[]): Place =>
  (x) => {
    const duo: Duo = [0, 0];
    for (const part of parts) {
      const [a, b] = part(x);
      duo[0] += a;
      duo[1] += b;
    }
    return duo;
  };

/** A hit lands somewhere on every beat and echoes out to both sides. */
function echo(s: Frame): Place {
  const place = (back: number) => [0.3, 0.72, 0.18, 0.56][mod(s.cycle - back, 4)];
  return sum(...[0, 1, 2].map((k) => echoOf(s.f + k, place(k), s)));
}

const EMBERS = 9;
/** Embers thrown out from `at`, `age` cycles after the burst: they slow down, glimmer and die. */
function embers(
  age: number,
  at: number,
  seed: number,
  { f, px, ix, c1, c2 }: Frame
): (x: number) => number {
  const life = 1.2 + 1.8 * c2;
  if (age < 0 || age >= life) return () => 0;
  const gone = 1 - dying((age / life) * 0.9);
  const w = Math.max(0.02 + 0.09 * ix, 1.5 * px);
  const flash = dying(age / 0.6);
  const parts = Array.from({ length: EMBERS }, (_, j) => {
    const way = ((2 * j) / (EMBERS - 1) - 1) * (0.7 + 0.3 * pick(j + seed));
    return {
      pos: at + way * gone * (0.15 + 0.5 * c1),
      level: (1 - age / life) * (0.75 + 0.25 * turn(2 * f + pick(j + seed + 40)))
    };
  });
  return (x) => {
    let l = flash * dot(x - at, 0.25 + 2 * w);
    for (const p of parts) l += p.level * dot(x - p.pos, w);
    return l;
  };
}

/** A rocket climbs for two beats and bursts on the third; a second one from the other end between them. */
function firework(s: Frame): Place {
  const one = (mirrored: boolean) => {
    const u = mod(s.cycle + (mirrored ? 2 : 0), 4) + s.f;
    const top = mirrored ? 0.7 : 0.62;
    const climb = 1 - (1 - u / 2) * (1 - u / 2);
    const burst = embers(u - 2, top, mirrored ? 90 : 10, s);
    // the last embers of the burst before still glow while the next rocket climbs
    const old = embers(u + 2, top, mirrored ? 90 : 10, s);
    return (x: number): Duo => {
      const y = mirrored ? 1 - x : x;
      return [u < 2 ? tail(top * climb - y, 0.12 + 0.25 * s.ix, s.px) : 0, burst(y) + old(y)];
    };
  };
  const up = one(false);
  const down = one(true);
  return (x) => {
    const [r1, b1] = up(x);
    const [r2, b2] = down(x);
    return [r1 + b2, r2 + b1];
  };
}

/** Two cords twisted into a rope that turns and travels, threads running inside, a soft kick on the beat. */
function rope({ cycle, f, px, ix, c1, c2 }: Frame): Place {
  const t = mod(cycle, 16) + f;
  const twists = 0.75 + 3.25 * ix;
  const kick = 1 - c2 * (1 - (1 - f) * (1 - f));
  const deep = c1 * seen(twists * 5 * px);
  return (x) => {
    const side = turn(x * twists - t / 4);
    const a = smooth(0.5 + 1.6 * side);
    const round = 0.45 + 0.55 * Math.abs(side); // darker where the cords cross
    const thread = (way: number) => 1 - deep * (0.5 - 0.5 * turn(x * twists * 5 + way * (t / 2)));
    return [a * round * kick * thread(1), (1 - a) * round * kick * thread(-1)];
  };
}

/** How high Tide's wave of this cycle comes. */
const height = (cycle: number, { ix, c2 }: Frame) =>
  (0.3 + 0.7 * ix) * (1 - [0.7, 0, 0.45, 0.2][mod(cycle, 4)] * c2);

/** What stays of Tide's water between two waves. */
const LOW = 0.18;
/** A wave rolls up the strip once a cycle, drains back and leaves foam that melts. */
function tide(s: Frame): Place {
  const { cycle, f, px, c1 } = s;
  const top = height(cycle, s);
  const before = height(cycle - 1, s);
  const u = f / 0.45;
  const come = f < 0.45 ? 1 - (1 - u) * (1 - u) : 1 - smooth((f - 0.45) / 0.55);
  const front = LOW + (Math.max(top, LOW) - LOW) * come;
  const edge = Math.max(0.09, 2 * px);
  const crest = 1 - 0.5 * f;
  const fresh = f < 0.45 ? 0 : dying((f - 0.45) / 1.1);
  const old = dying((f + 0.55) / 1.1);
  const rough = 0.4 * seen(17 * px);
  return (x) => {
    const body = (0.35 + 0.45 * Math.min(1, x / top)) * smooth((front - x) / edge);
    const grain = 0.6 + rough * turn(x * 17) * turn(x * 7.3 + f);
    const wet = (reach: number, level: number) => level * smooth((reach - x) / 0.06);
    const foam = x > front ? c1 * grain * Math.max(wet(top, fresh), wet(before, old)) : 0;
    return [body, crest * dot(x - front, edge) + foam];
  };
}

/** Soft curtains drift at different speeds and fold where they overlap: no pulse. */
function curtains({ cycle, f, ix, c1, c2 }: Frame): Place {
  const t = (mod(cycle, 16) + f) / 4;
  const folds = 0.5 + 2.5 * ix;
  const depth = c1;
  return (x) => {
    const w = x + 0.07 * turn(x * 1.3 + t) + 0.05 * turn(x * 2.1 - 2 * t);
    const wave = (k: number, by: number) => 0.5 + 0.5 * turn(w * folds * k + by);
    const fine = wave(3, 0.6 - 3 * t);
    const soft = (v: number) => 1 - depth * (1 - v * v);
    return [
      soft(wave(1, -t)) * (1 - c2 * (1 - fine)),
      soft(wave(1.45, 0.3 + 2 * t)) * (1 - c2 * fine)
    ];
  };
}

/** Scattered dots tremble, get pulled together and melt into one block: Pull (ix) 0..1 is the way there. */
function magnet({ cycle, f, px, ix, c1, c2 }: Frame): Place {
  const count = 6 + 2 * Math.floor(c1 * 5);
  const pull = ix * ix;
  const t = mod(cycle, 2) + f;
  const beat = 0.6 + 0.4 * (1 - f) * (1 - f);
  const w = Math.max((0.3 / count) * (1 - pull) + 0.1 * pull, 1.5 * px);
  const dots = Array.from({ length: count }, (_, j) => {
    const home = (j + 0.5 + 0.6 * (pick(j) - 0.5)) / count;
    const packed = 0.5 + ((j + 0.5) / count - 0.5) * 0.3;
    const shake = (0.35 / count) * c2 * (1 - pull) * turn(t / 2 + pick(j + 50));
    return home + (packed - home) * pull + shake;
  });
  const block = smooth((ix - 0.5) * 2);
  const reach = block * 0.62;
  return (x) => {
    const duo: Duo = [0, 0];
    dots.forEach((at, j) => (duo[j & 1] += beat * dot(x - at, w)));
    const core = block * smooth((reach - Math.abs(x - 0.5)) / 0.12 + 0.2);
    return [duo[0] + core, duo[1] * (1 - block) + 0.35 * core];
  };
}

// Combinations: one story's function fed into another's.

/** Crash whose burst throws Firework's embers, still flying when the next beams meet. */
function supernova(s: Frame): Place {
  const beams = crash({ ...s, c1: 0.35 });
  const now = embers(s.f, meeting(s.cycle, s.c2), 10, { ...s, c2: 0.45 });
  const old = embers(s.f + 1, meeting(s.cycle - 1, s.c2), 10, { ...s, c2: 0.45 });
  const even = mod(s.cycle, 2);
  return (x) => {
    const [a, b] = beams(x);
    const n = now(x);
    const o = old(x);
    return even ? [a + n, b + o] : [a + o, b + n];
  };
}

/** Tide made of Rope: the wave uncovers the turning rope and hides it again. */
function flood(s: Frame): Place {
  const water = tide({ ...s, c1: 0.5 });
  // four turns of the rope to a wave
  const t = 4 * (mod(s.cycle, 4) + s.f);
  const inside = rope({
    ...s,
    cycle: Math.floor(t),
    f: t - Math.floor(t),
    ix: s.c1,
    c1: 0.6,
    c2: 0
  });
  return (x) => {
    const [body, foam] = water(x);
    const [a, b] = inside(x);
    const under = clamp01(1.6 * body);
    return [under * a, under * b + foam];
  };
}

/** Echo's hits light up the Curtains hanging dim behind them. */
function storm(s: Frame): Place {
  const t = (mod(s.cycle, 64) + s.f) / 4;
  const behind = curtains({
    ...s,
    cycle: Math.floor(t),
    f: t - Math.floor(t),
    ix: s.c1,
    c1: 0.9,
    c2: 0.4
  });
  const hits = echo({ ...s, c1: 0.6, c2: 0.5 });
  const dim = 0.1 + 0.6 * s.c2;
  return (x) => {
    const [a, b] = behind(x);
    const [h, g] = hits(x);
    return [a * dim + h * (0.35 + a), b * dim + g * (0.35 + b)];
  };
}

/** Rope with a shock running out from the middle on every beat, bending the cords as it passes. */
function shockwave(s: Frame): Place {
  const cords = rope({ ...s, c1: 0.4, c2: 0.35 });
  const run = 0.75 * (1 - (1 - s.f) * (1 - s.f));
  const push = (0.05 + 0.25 * s.c1) * (1 - s.f);
  const w = 0.1 + 0.2 * s.c2;
  const lit = (1 - s.f) * (1 - s.f);
  return (x) => {
    const from = Math.abs(x - 0.5);
    const near = dot(from - run, w);
    const [a, b] = cords(x + (x < 0.5 ? push : -push) * near);
    const glow = lit * near;
    return [a * (0.6 + 0.4 * lit) + glow * 0.7, b * (0.6 + 0.4 * lit) + glow * 0.7];
  };
}

/** Curtains folded into mirror images around a middle that wanders: a kaleidoscope. */
function kaleido(s: Frame): Place {
  const cloth = curtains({ ...s, c1: 0.95, c2: 0.5 * s.c2 + 0.3 });
  const mid = 0.5 + 0.12 * turn((mod(s.cycle, 8) + s.f) / 8);
  const pieces = 1 + Math.floor(s.c1 * 3.99);
  return (x) => {
    const y = Math.abs(x - mid) * pieces;
    const n = Math.floor(y);
    return cloth((n & 1 ? n + 1 - y : y - n) * 0.8);
  };
}

/** Magnet pulls the dots together for three beats, the fourth throws them out as Firework's embers. */
function bigBang(s: Frame): Place {
  const u = mod(s.cycle - 1, 4) + s.f;
  const dots = magnet({ ...s, ix: 0.25 + 0.55 * smooth(u / 3), c1: s.c1 });
  const spread = { ...s, c1: 0.9, c2: 0.9 };
  const burst = embers(mod(s.cycle, 4) + s.f, 0.5, 10, spread);
  const there = u < 3 ? smooth(u * 1.5) : 0;
  return (x) => {
    const [a, b] = dots(x);
    const l = burst(x);
    return [there * a + l, there * b + 0.4 * l * s.c2];
  };
}

/** Rope sucked into the middle: the twists get tighter towards it and run inward. */
function vortex(s: Frame): Place {
  const t = mod(s.cycle, 16) + s.f;
  const kick = 1 - s.c2 * (1 - (1 - s.f) * (1 - s.f));
  const tight = 0.05 + 0.4 * (1 - s.c1);
  const twists = 1 + 4 * s.ix;
  return (x) => {
    const from = Math.abs(x - 0.5) * 2;
    const deep = (from * (1 + tight)) / (from + tight); // 0..1, steep near the middle
    const slope = (2 * twists * (1 + tight) * tight) / ((from + tight) * (from + tight));
    const side = seen(slope * s.px) * turn(deep * twists + t / 2 + (x < 0.5 ? 0 : 0.5));
    const a = smooth(0.5 + 1.4 * side);
    const l = (0.35 + 0.65 * Math.abs(side)) * kick;
    return [a * l, (1 - a) * l];
  };
}

const STORIES: Record<string, (s: Frame) => Place> = {
  "Fest Crash": crash,
  "Fest Cradle": cradle,
  "Fest Echo": echo,
  "Fest Firework": firework,
  "Fest Rope": rope,
  "Fest Tide": tide,
  "Fest Curtains": curtains,
  "Fest Magnet": magnet,
  "Fest Supernova": supernova,
  "Fest Flood": flood,
  "Fest Storm": storm,
  "Fest Shockwave": shockwave,
  "Fest Kaleido": kaleido,
  "Fest Big Bang": bigBang,
  "Fest Vortex": vortex
};

/** The light of the story effect `name` along the strip in this frame, null for other effects. */
export function storyAt(
  name: string,
  effect: WledEffect,
  len: number,
  cycle: number,
  f: number
): Place | null {
  const story = Object.hasOwn(STORIES, name) ? STORIES[name] : undefined;
  const { ix, c1, c2 } = effect;
  return story?.({ cycle, f, px: 1 / len, ix: ix / 255, c1: c1 / 255, c2: c2 / 255 }) ?? null;
}
