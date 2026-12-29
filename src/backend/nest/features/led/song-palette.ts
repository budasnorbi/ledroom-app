import type { Rgb } from "./led.types";

/**
 * A song's two LED colors (main + accent), cleaned up whatever chose them (the
 * cover, the AI, the rules, or the user): hues snap to ones that look clean on
 * LEDs (no olive, chartreuse or muddy in-betweens), the main color is fully
 * saturated, and the accent is clearly apart from it without clashing (no
 * red with green). How the accent relates to the main color varies per song,
 * so the library doesn't all share one look.
 */

/** Hues (degrees) that look clean on LEDs; others snap to the nearest. */
export const LED_HUES = [0, 18, 35, 50, 120, 160, 180, 200, 225, 250, 275, 300, 325];
/** The accent is at least this far round the color wheel from the main color. */
export const MIN_PAIR_GAP_DEG = 60;
/**
 * Accent positions tried for a derived accent (degrees from the main color), in
 * the order the song's seed rotates: split complements, complement, triads.
 */
const ACCENT_STEPS = [150, 210, 180, 120, 240];
/** Accents are a little lighter than the main color; some songs get a pale one. */
const ACCENT_SAT = 0.85;
const PALE_ACCENT_SAT = 0.45;
/** Share of songs (by seed) with a pale accent. */
const PALE_SHARE = 0.25;

export function hueOf([r, g, b]: Rgb): { h: number; s: number; v: number } {
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  const v = max / 255;
  const s = max ? d / max : 0;
  if (!d) return { h: 0, s, v };
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s, v };
}

export function hsvToRgb(h: number, s: number, v: number): Rgb {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))));
  };
  return [f(5), f(3), f(1)];
}

export const hueGap = (a: number, b: number) => {
  const d = Math.abs(a - b) % 360;
  return Math.min(d, 360 - d);
};

/** The LED-clean hue nearest to `h`. */
export function cleanHue(h: number): number {
  return LED_HUES.reduce((best, x) => (hueGap(x, h) < hueGap(best, h) ? x : best));
}

const isRed = (h: number) => h >= 335 || h <= 25;
const isGreen = (h: number) => h >= 95 && h <= 150;

/** Whether two hues make a good pair: far enough apart, and not red with green. */
export function goodPair(main: number, accent: number): boolean {
  if (hueGap(main, accent) < MIN_PAIR_GAP_DEG) return false;
  return !((isRed(main) && isGreen(accent)) || (isGreen(main) && isRed(accent)));
}

/** A grey / white / black color: no hue of its own (the user may pick white as accent). */
const isNeutral = (c: Rgb) => hueOf(c).s < 0.15;

/**
 * The song's colors cleaned up: hues snapped to LED-clean ones, main at full
 * color, the accent kept when it pairs well with the main color, else moved
 * round the wheel to the first good spot (where to start depends on `seed`,
 * 0..1, so songs vary). A white accent stays white.
 */
export function cleanPair([main, accent]: [Rgb, Rgb], seed: number): [Rgb, Rgb] {
  const mainHue = cleanHue(hueOf(main).h);
  const pale = seed % 1 < PALE_SHARE;
  const accentSat = pale ? PALE_ACCENT_SAT : ACCENT_SAT;
  if (isNeutral(accent)) return [hsvToRgb(mainHue, 1, 1), accent];
  let accentHue = cleanHue(hueOf(accent).h);
  if (!goodPair(mainHue, accentHue)) {
    const start = Math.floor(seed * 7919) % ACCENT_STEPS.length;
    const steps = ACCENT_STEPS.map((_, i) => ACCENT_STEPS[(start + i) % ACCENT_STEPS.length]);
    const step = steps.find((d) => goodPair(mainHue, cleanHue(mainHue + d))) ?? 180;
    accentHue = cleanHue((mainHue + step) % 360);
  }
  return [hsvToRgb(mainHue, 1, 1), hsvToRgb(accentHue, accentSat, 1)];
}

/** Degrees between two hues tried for a new pair. */
const HUE_STEP = 3;
/** A new pair's colors are at least this far from the ones they replace, to be seen as new. */
const NEW_GAP_DEG = 30;
/** A new pair is at least this share of the farthest pair's distance from the other songs' pairs. */
const FAR_ENOUGH = 0.5;

/**
 * New colors for a song: two pure ones that go together, clearly other than `now`, and random
 * among those well away from every pair in `used` (the other songs', either way round). Not just
 * the farthest: those are so few that asking again went back and forth between two pairs.
 * No hues from 45 to 150 degrees: muddy on LEDs.
 */
export function newPair(used: [Rgb, Rgb][], now: [Rgb, Rgb] | null): [Rgb, Rgb] {
  const huesOf = ([m, a]: [Rgb, Rgb]) => [hueOf(m).h, hueOf(a).h] as const;
  const apart = (m: number, a: number, [x, y]: readonly [number, number]) =>
    Math.min(hueGap(m, x) + hueGap(a, y), hueGap(m, y) + hueGap(a, x));
  const taken = used.map(huesOf);
  const old = now && huesOf(now);
  const hues = Array.from({ length: 360 / HUE_STEP }, (_, i) => i * HUE_STEP).filter(
    (h) => h <= 45 || h >= 150
  );
  const pairs: { m: number; a: number; far: number }[] = [];
  for (const m of hues)
    for (const a of hues) {
      if (!goodPair(m, a)) continue;
      if (old && (hueGap(m, old[0]) < NEW_GAP_DEG || hueGap(a, old[1]) < NEW_GAP_DEG)) continue;
      if (old && apart(m, a, old) < 2 * NEW_GAP_DEG) continue;
      pairs.push({ m, a, far: Math.min(360, ...taken.map((t) => apart(m, a, t))) });
    }
  const best = pairs.reduce((max, p) => Math.max(max, p.far), 0);
  const good = pairs.filter((p) => p.far >= best * FAR_ENOUGH);
  const { m, a } = good[Math.floor(Math.random() * good.length)];
  return [hsvToRgb(m, 1, 1), hsvToRgb(a, 1, 1)];
}
