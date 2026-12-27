import { isColorParam, isSteppedParam } from "@backend/nest/features/led/automation";
import type { AutomationParam, Keyframe, Rgb } from "@backend/nest/features/led/led.types";
import type { MusicPattern } from "@backend/nest/features/song-analysis/song-patterns";

/** Parameters a curve from the music suits: on the period, speed and direction, effects jump or leave the beat. */
export const takesMusic = (param: AutomationParam) => !["period", "sx", "dir"].includes(param);

/** Smoothing (ms) at the slider's end. */
const MAX_SMOOTH_MS = 600;
/** How far (share of the range) a point may be off the line to be left out, at both slider ends. */
const TOLERANCE = [0.03, 0.12];
/** A staircase's shortest step (ms). */
const MIN_STEP_MS = 60;

/** Smoothed values: a level still rises exactly with its sound and only falls slower; a line is averaged. */
export function smoothed(
  { kind, values }: Pick<MusicPattern, "kind" | "values">,
  stepMs: number,
  smooth: number
): number[] {
  const width = Math.round((smooth * MAX_SMOOTH_MS) / stepMs);
  if (!width) return values;
  if (kind === "level") {
    let held = 0;
    return values.map((v) => (held = Math.max(v, held - 1 / width)));
  }
  const half = Math.ceil(width / 2);
  const sums = [0];
  for (const v of values) sums.push(sums[sums.length - 1] + v);
  return values.map((_, i) => {
    const a = Math.max(0, i - half);
    const b = Math.min(values.length, i + half + 1);
    return (sums[b] - sums[a]) / (b - a);
  });
}

/** The indexes to keep so that straight lines between them stay within `tolerance` of `values`. */
function corners(values: number[], tolerance: number): number[] {
  const keep = new Set([0, values.length - 1]);
  const open: [number, number][] = [[0, values.length - 1]];
  for (let span = open.pop(); span; span = open.pop()) {
    const [a, b] = span;
    let worst = tolerance;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const off = Math.abs(values[i] - (values[a] + ((values[b] - values[a]) * (i - a)) / (b - a)));
      if (off > worst) {
        worst = off;
        at = i;
      }
    }
    if (at < 0) continue;
    keep.add(at);
    open.push([a, at], [at, b]);
  }
  return [...keep].sort((a, b) => a - b);
}

/** Curve points for `param` that follow `pattern` over a region of `lengthMs`, between `low` and `high`. */
export function musicCurve(
  param: AutomationParam,
  pattern: Pick<MusicPattern, "kind" | "values">,
  stepMs: number,
  lengthMs: number,
  { smooth, low, high }: { smooth: number; low: number | Rgb; high: number | Rgb }
): Keyframe[] {
  const values = smoothed(pattern, stepMs, smooth);
  if (!values.length) return [];
  const tolerance = TOLERANCE[0] + (TOLERANCE[1] - TOLERANCE[0]) * smooth;
  const at = (v: number): number | Rgb =>
    isColorParam(param)
      ? ((low as Rgb).map((c, i) => Math.round(c + ((high as Rgb)[i] - c) * v)) as Rgb)
      : Math.round((low as number) + ((high as number) - (low as number)) * v);
  const key = (i: number): Keyframe => ({
    t: Math.min(lengthMs, i * stepMs),
    v: at(values[i]),
    bend: 0
  });
  if (!isSteppedParam(param)) return corners(values, tolerance).map(key);
  const out = [key(0)];
  let last = 0;
  for (let i = 1; i < values.length; i++) {
    if ((i - last) * stepMs < MIN_STEP_MS || Math.abs(values[i] - values[last]) <= tolerance)
      continue;
    const next = key(i);
    if (next.v === out[out.length - 1].v) continue;
    out.push(next);
    last = i;
  }
  return out;
}
