import { directionMode, restartCycles } from "./effect-catalog";
import type { Automation, AutomationParam, Keyframe, Rgb, WledEffect } from "./led.types";

/**
 * Parameter automation ("curve lanes") for a region: keyframes per parameter,
 * evaluated over time. Pure functions shared by the backend scheduler (sends the
 * values to WLED during playback) and the renderer (lane drawing, Fest preview).
 *
 * Keyframe times are ms from the region start, so curves move with the region.
 * Between two keyframes the value follows a curve shaped by the first keyframe's
 * `bend` (-1..1): 0 = straight, > 0 = slow start / fast end (ease in),
 * < 0 = fast start / slow end (ease out).
 *
 * The `period` lane holds log2 of the cycle length in beats (0 = 1 beat,
 * 5 = 32 beats, -5 = 1/32 beat), so speed ramps feel even. Faster cycles are not
 * offered: strobing above ~1/32 beat blends into a steady light for the eye.
 */

export const NUMERIC_PARAMS = ["period", "sx", "ix", "c1", "c2", "c3", "bri", "dir"] as const;
export const COLOR_PARAMS = ["col0", "col1", "col2"] as const;

/** Value range of each numeric parameter. */
export const PARAM_RANGE: Record<(typeof NUMERIC_PARAMS)[number], { min: number; max: number }> = {
  period: { min: -5, max: 5 },
  sx: { min: 0, max: 255 },
  ix: { min: 0, max: 255 },
  c1: { min: 0, max: 255 },
  c2: { min: 0, max: 255 },
  c3: { min: 0, max: 31 },
  bri: { min: 0, max: 255 },
  dir: { min: -1, max: 1 }
};

export const isColorParam = (p: AutomationParam): p is (typeof COLOR_PARAMS)[number] =>
  (COLOR_PARAMS as readonly string[]).includes(p);

/** Beats per cycle for a period lane value (log2 beats), clamped to the lane range. */
const periodBeats = (log2Beats: number) =>
  Math.pow(2, Math.max(PARAM_RANGE.period.min, Math.min(PARAM_RANGE.period.max, log2Beats)));

/**
 * An effect whose period follows its region (`periodFit`) with the period for a
 * region of `lengthMs` at `bpm`; other effects unchanged.
 */
export function fitPeriod(effect: WledEffect, lengthMs: number, bpm: number | null): WledEffect {
  if (!effect.periodFit || !bpm || lengthMs <= 0) return effect;
  return { ...effect, period: (lengthMs * bpm) / 60000 / effect.periodFit };
}

/** Cycle phase (0..1) of a region starting `beats` beats after the song's first bar. */
export function barPhase(beats: number, period: number): number {
  const p = beats / period;
  const phase = p - Math.floor(p);
  // float noise just below a whole cycle is a whole cycle
  return phase > 1 - 1e-6 ? 0 : phase;
}

/**
 * An effect whose cycles follow the song's bars (`phase` set) with the phase for
 * a region starting at `startMs`, so a region that starts mid-bar keeps the beat
 * of the bars around it. `beatTimesMs` / `firstBarMs` = the song's beat grid.
 * Effects without `phase`, fitted to their region or without a period unchanged.
 */
export function alignToBars(
  effect: WledEffect,
  startMs: number,
  beatTimesMs: number[],
  firstBarMs: number | undefined
): WledEffect {
  if (effect.phase === undefined || effect.periodFit || !effect.period) return effect;
  if (!beatTimesMs.length || firstBarMs === undefined) return effect;
  const nearest = (ms: number) => {
    let best = 0;
    for (let i = 1; i < beatTimesMs.length; i++) {
      if (Math.abs(beatTimesMs[i] - ms) < Math.abs(beatTimesMs[best] - ms)) best = i;
    }
    return best;
  };
  return { ...effect, phase: barPhase(nearest(startMs) - nearest(firstBarMs), effect.period) };
}

/** Curve shape: maps 0..1 progress through a segment to 0..1 value progress. */
export function bendShape(u: number, bend: number): number {
  const k = 1 + Math.abs(bend) * 4;
  return bend >= 0 ? Math.pow(u, k) : 1 - Math.pow(1 - u, k);
}

/**
 * Lanes that hold each point's value until the next point (a staircase) instead
 * of curving between them: the period, so speeds only take musical values and
 * the effect stays on the beat (a build-up doubles its speed in steps), and c3,
 * a count in the festival effects (copies, steps, zones) that changes on a point.
 */
export const isSteppedParam = (param: AutomationParam): boolean =>
  param === "period" || param === "c3";

/**
 * Value of one lane at `t` (ms from region start); undefined for an empty lane.
 * `stepped`: hold each point's value until the next point.
 */
export function laneValue(
  keys: Keyframe[] | undefined,
  t: number,
  stepped = false
): number | Rgb | undefined {
  if (!keys || keys.length === 0) return undefined;
  if (t <= keys[0].t) return keys[0].v;
  const last = keys[keys.length - 1];
  if (t >= last.t) return last.v;
  let i = 0;
  while (i < keys.length - 2 && keys[i + 1].t <= t) i++;
  const a = keys[i];
  const b = keys[i + 1];
  if (stepped) return a.v;
  const span = b.t - a.t;
  const u = span > 0 ? bendShape((t - a.t) / span, a.bend) : 1;
  if (typeof a.v === "number" && typeof b.v === "number") return a.v + (b.v - a.v) * u;
  const ca = a.v as Rgb;
  const cb = b.v as Rgb;
  return [0, 1, 2].map((c) => Math.round(ca[c] + (cb[c] - ca[c]) * u)) as unknown as Rgb;
}

const clampInt = (v: number, min: number, max: number) =>
  Math.round(Math.max(min, Math.min(max, v)));

/** The effect with every automated parameter set to its value at `t` (ms from region start). */
export function effectAt(
  effect: WledEffect,
  automation: Automation | undefined,
  t: number
): WledEffect {
  if (!automation) return effect;
  const out: WledEffect = { ...effect, col: [...effect.col] as WledEffect["col"] };
  for (const p of NUMERIC_PARAMS) {
    const v = laneValue(automation[p], t, isSteppedParam(p));
    if (typeof v !== "number") continue;
    if (p === "period") out.period = periodBeats(v);
    // brightness keeps its fraction (16 bit opacity), the direction is a share
    else if (p === "bri" || p === "dir")
      out[p] = Math.max(PARAM_RANGE[p].min, Math.min(PARAM_RANGE[p].max, v));
    else out[p] = clampInt(v, PARAM_RANGE[p].min, PARAM_RANGE[p].max);
  }
  COLOR_PARAMS.forEach((p, i) => {
    const v = laneValue(automation[p], t);
    if (Array.isArray(v)) out.col[i] = v;
  });
  return out;
}

/**
 * The region's fade in / fade out (effect.fadeIn / fadeOut, beats) as a brightness
 * factor 0..1 at `t` ms into a region `lengthMs` long. Linear: the firmware's
 * brightness is perceptual, so a linear ramp looks even.
 */
export function fadeFactor(
  effect: WledEffect,
  t: number,
  lengthMs: number,
  beatMs: number
): number {
  const fadeIn = (effect.fadeIn ?? 0) * beatMs;
  const fadeOut = (effect.fadeOut ?? 0) * beatMs;
  let k = 1;
  if (fadeIn > 0) k *= Math.max(0, Math.min(1, t / fadeIn));
  if (fadeOut > 0) k *= Math.max(0, Math.min(1, (lengthMs - t) / fadeOut));
  return k;
}

/** A region's effect at `t` ms into it: its curves and its fades (beats of `beatMs`). */
export function regionEffectAt(
  region: { effect: WledEffect; automation?: Automation; startMs: number; endMs: number },
  t: number,
  beatMs: number
): WledEffect {
  const e = effectAt(region.effect, region.automation, t);
  const k = fadeFactor(region.effect, t, region.endMs - region.startMs, beatMs);
  return k < 1 ? { ...e, bri: (e.bri ?? 255) * k } : e;
}

/** A region's place on the song, for {@link fitAutomation}. */
export interface Span {
  startMs: number;
  endMs: number;
}

/**
 * A region's curves after its edges moved from `from` to `to`. Every point keeps
 * its place on the song, so the curve is not stretched: a grown edge extends the
 * curve with a flat line at its edge value (a smooth curve gets a new end point).
 * A shrunk start cuts the curve and puts a point with the cut value on the new
 * start; a shrunk end drops the points past it and runs a flat line from the last
 * point left to a new end point. A region moved as a whole (same length) keeps its curves as they are.
 * With `beatMs`, the steps of a speed staircase stay on whole beats of the region.
 */
export function fitAutomation(
  automation: Automation,
  from: Span,
  to: Span,
  beatMs?: number
): Automation {
  const lenMs = to.endMs - to.startMs;
  if (from.endMs - from.startMs === lenMs) return automation;
  const shift = from.startMs - to.startMs;
  const out: Automation = {};
  for (const [param, keys] of Object.entries(automation) as [AutomationParam, Keyframe[]][]) {
    if (!keys.length) continue;
    const stepped = isSteppedParam(param);
    const moved = keys.map((k) => ({ ...k, t: k.t + shift }));
    const atStart = laneValue(moved, 0, stepped)!;
    // a point on the end stays (a step there never plays, so a staircase drops it)
    let lane = moved.filter((k) => k.t > 0 && (stepped ? k.t < lenMs : k.t <= lenMs));
    // the segment cut by the start keeps the bend of the point it started at
    const before = moved.filter((k) => k.t <= 0).pop();
    lane.unshift({ t: 0, v: atStart, bend: before && before.t < 0 ? before.bend : 0 });
    const last = lane[lane.length - 1];
    // the curve's value at the new end (a cut through a fade keeps the fade up to there)
    if (!stepped && last.t < lenMs) lane.push({ t: lenMs, v: laneValue(moved, lenMs)!, bend: 0 });
    if (stepped && beatMs && beatMs > 0) {
      lane = lane.map((k) => ({ ...k, t: Math.round(k.t / beatMs) * beatMs }));
      // steps rounded onto the same beat: the later one wins
      lane = lane.filter((k, i) => k.t < lenMs && lane[i + 1]?.t !== k.t);
    }
    out[param] = lane;
  }
  return out;
}

/** Simpson steps per stretch of a direction curve (between two points of either lane). */
const DIR_STEPS = 8;

/**
 * Cycle position (cycles since the region start, plus the effect's start `phase`)
 * at `t` ms into the region, for a clock effect whose period and direction may be
 * automated. A changing period or direction changes the speed, not the phase, so
 * the position is the integral of direction / period over time. A mirroring
 * effect (directionMode()) integrates |direction|: it always runs forward (a fade
 * stays a fade, a build keeps building) and the sign mirrors the strip instead
 * (see regionClockAt()); a reversing one runs backwards where the direction is
 * below 0, turning around without a jump. This is also what the device does with
 * phase-continuous clock updates.
 */
export function cyclePosition(
  effect: WledEffect,
  automation: Automation | undefined,
  beatMs: number,
  t: number
): number {
  const periodLane = automation?.period?.length ? automation.period : undefined;
  const dirLane = automation?.dir?.length ? automation.dir : undefined;
  const start = effect.phase ?? 0;
  const reverses = directionMode(effect.fxName, effect) === "reverse";
  const speed = (dir: number) => (reverses ? dir : Math.abs(dir));
  const baseDir = speed(effect.dir ?? 1);
  const periodMsAt = (u: number) =>
    beatMs *
    (periodLane ? periodBeats(laneValue(periodLane, u, true) as number) : (effect.period ?? 1));
  if (!periodLane && !dirLane) return start + (baseDir * t) / periodMsAt(0);
  // stretches between the points of both lanes: the period is constant in each (a
  // staircase), the direction a smooth curve (Simpson's rule)
  const cuts = [0, t];
  for (const k of [...(periodLane ?? []), ...(dirLane ?? [])])
    if (k.t > 0 && k.t < t) cuts.push(k.t);
  cuts.sort((a, b) => a - b);
  const dirAt = (u: number) => (dirLane ? speed(laneValue(dirLane, u) as number) : baseDir);
  let pos = start;
  for (let i = 0; i + 1 < cuts.length; i++) {
    const a = cuts[i];
    const b = cuts[i + 1];
    if (b <= a) continue;
    let integral: number;
    if (!dirLane) integral = baseDir * (b - a);
    else {
      const h = (b - a) / DIR_STEPS;
      let sum = dirAt(a) + dirAt(b);
      for (let k = 1; k < DIR_STEPS; k++) sum += (k % 2 ? 4 : 2) * dirAt(a + k * h);
      integral = (sum * h) / 3;
    }
    pos += integral / periodMsAt(a);
  }
  return pos;
}

/** Below this direction share the clock stands still (holds) instead of crawling. */
const MIN_DIR = 0.01;
/** A melody note's cycle lasts until the next note, at most this many beats. */
export const MAX_NOTE_BEATS = 2;

/** The cycle clock of a clock effect at one moment, as the device should run it. */
export interface ClockState {
  /** Cycles since the region start (melody: note index in the song). */
  position: number;
  /** Cycle length (ms); negative = runs backwards (a reversing effect, see DirectionMode). */
  periodMs: number;
  /** Stands still at `position`. */
  hold: boolean;
  /** The strip is mirrored: the effect starts from the other end (direction below 0). */
  mirrored?: boolean;
}

/** Bisection steps to find when a restart began (2^-20 of the region time: sub-ms). */
const RESTART_SEARCH_STEPS = 20;

/**
 * Whether the strip is mirrored at `t` ms into the region: the direction's sign
 * where the current restart (restartCycles()) began, so a direction change shows
 * from the next restart on and never flips a pattern in the middle. `position` =
 * the clock position at `t`.
 */
function mirroredAt(
  effect: WledEffect,
  automation: Automation | undefined,
  beatMs: number,
  t: number,
  position: number
): boolean {
  const dirLane = automation?.dir?.length ? automation.dir : undefined;
  if (!dirLane) return (effect.dir ?? 1) < 0;
  const dirAt = (u: number) => laneValue(dirLane, u) as number;
  const span = restartCycles(effectAt(effect, automation, t));
  const restart = Math.floor(position / span + 1e-9) * span;
  // the region started inside this restart: its direction at the start
  if (restart <= cyclePosition(effect, automation, beatMs, 0) || t <= 0) return dirAt(0) < 0;
  // the position only grows: find when it reached the restart
  let lo = 0;
  let hi = t;
  for (let i = 0; i < RESTART_SEARCH_STEPS; i++) {
    const mid = (lo + hi) / 2;
    if (cyclePosition(effect, automation, beatMs, mid) < restart) lo = mid;
    else hi = mid;
  }
  // the clock stood still there (direction near 0): the side it moved off to
  const at = Math.abs(dirAt(hi)) >= MIN_DIR ? hi : t;
  return dirAt(at) < 0;
}

/** Index of the last of the sorted `notes` at or before `songMs` (-1: before the first). */
function lastNoteIndex(notes: readonly number[], songMs: number): number {
  let lo = 0;
  let hi = notes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (notes[mid] <= songMs) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/**
 * Clock of an effect that follows melody notes: one cycle per note, from its onset
 * to the next one (at most MAX_NOTE_BEATS), then it holds at the end of the cycle
 * (a flash has faded, a sweep has arrived) until the next note.
 */
export function melodyClock(notes: readonly number[], songMs: number, beatMs: number): ClockState {
  const END = 0.9999;
  const k = lastNoteIndex(notes, songMs);
  if (k < 0) return { position: -1 + END, periodMs: beatMs, hold: true };
  const next = k + 1 < notes.length ? notes[k + 1] : Infinity;
  const periodMs = Math.max(1, Math.min(next - notes[k], MAX_NOTE_BEATS * beatMs));
  const u = (songMs - notes[k]) / periodMs;
  return u >= END
    ? { position: k + END, periodMs, hold: true }
    : { position: k + u, periodMs, hold: false };
}

/**
 * Cycle clock of a region's clock effect at `t` ms into the region: from the
 * period and direction curves, or from the melody notes it follows.
 */
export function regionClockAt(
  region: { startMs: number; effect: WledEffect; automation?: Automation; notes?: number[] },
  beatMs: number,
  t: number
): ClockState {
  if (region.effect.follow && region.notes)
    return melodyClock(region.notes, region.startMs + t, beatMs);
  const current = effectAt(region.effect, region.automation, t);
  const position = cyclePosition(region.effect, region.automation, beatMs, t);
  const periodMs = beatMs * (current.period ?? 1);
  const dir = current.dir ?? 1;
  if (directionMode(region.effect.fxName, region.effect) === "reverse") {
    // plays backwards below 0: a negative period
    if (Math.abs(dir) < MIN_DIR) return { position, periodMs, hold: true };
    return { position, periodMs: periodMs / dir, hold: false };
  }
  const mirrored = mirroredAt(region.effect, region.automation, beatMs, t, position);
  if (Math.abs(dir) < MIN_DIR) return { position, periodMs, hold: true, mirrored };
  return { position, periodMs: periodMs / Math.abs(dir), hold: false, mirrored };
}
