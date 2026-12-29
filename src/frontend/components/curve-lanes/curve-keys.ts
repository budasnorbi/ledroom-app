import type { Keyframe } from "@backend/nest/features/led/led.types";

/**
 * Curve points of one region's lane. A curve starts at the region's start and ends
 * at its end: those points (the anchors) sit on the edges and only change value; the
 * points between move freely, but never past a neighbour. On a staircase lane
 * (`stepped`: each value holds until the next point) a step on the region's end
 * would play nothing, so its end anchor is only the end of the last step: it always
 * has that step's value, and changing one changes the other. The lane plays the same
 * with or without anchors (a lane holds its first value before the first point and
 * its last after the last).
 */

/** The keys sorted, inside [0, lengthMs], with their anchors. */
export function anchored(keys: Keyframe[], lengthMs: number, stepped = false): Keyframe[] {
  const out = keys
    .map((k) => ({ ...k, t: Math.max(0, Math.min(lengthMs, k.t)) }))
    .sort((a, b) => a.t - b.t);
  if (!out.length) return out;
  if (out[0].t > 0) out.unshift({ t: 0, v: out[0].v, bend: 0 });
  // a step on the region's end never plays: the end anchor just closes the last step
  if (stepped) while (out.length > 1 && out[out.length - 1].t >= lengthMs) out.pop();
  const last = out[out.length - 1];
  // moving a region changes its length by tiny fractions of a ms (fitAutomation leaves them):
  // the point on its end is still the end anchor, not one under a second
  if (!stepped && lengthMs - last.t < 0.5) last.t = lengthMs;
  if (stepped || last.t < lengthMs) out.push({ t: lengthMs, v: last.v, bend: 0 });
  return out;
}

/** The first and the last point: pinned to the region's edges. */
export const isAnchor = (keys: Keyframe[], i: number): boolean => i === 0 || i === keys.length - 1;

/** Point `i` set to value `v` (a staircase's last step and end anchor change together). */
export function setValue(
  keys: Keyframe[],
  i: number,
  v: Keyframe["v"],
  stepped = false
): Keyframe[] {
  const end = keys.length - 1;
  const twin = !stepped || end < 1 ? -1 : i === end ? end - 1 : i === end - 1 ? end : -1;
  return keys.map((k, j) => (j === i || j === twin ? { ...k, v } : k));
}

/** Point `i` moved to (t, v): anchors keep their time, others stay between their neighbours. */
export function movePoint(
  keys: Keyframe[],
  i: number,
  t: number,
  v: Keyframe["v"],
  lengthMs: number,
  stepped = false
): Keyframe[] {
  const time = isAnchor(keys, i)
    ? keys[i].t
    : Math.max(keys[i - 1].t, Math.min(keys[i + 1]?.t ?? lengthMs, t));
  return setValue(keys, i, v, stepped).map((k, j) => (j === i ? { ...k, t: time } : k));
}

/** Points `i` and `i + 1` (a jump) moved together so the first is at `t`, between their neighbours. */
export function moveJump(keys: Keyframe[], i: number, t: number): Keyframe[] {
  const gap = keys[i + 1].t - keys[i].t;
  const time = Math.max(keys[i - 1].t, Math.min(keys[i + 2].t - gap, t));
  return keys.map((k, j) =>
    j === i ? { ...k, t: time } : j === i + 1 ? { ...k, t: time + gap } : k
  );
}

/** A new point at (t, v), between the points around it. */
export function addPoint(keys: Keyframe[], t: number, v: Keyframe["v"]): Keyframe[] {
  return [...keys, { t, v, bend: 0 }].sort((a, b) => a.t - b.t);
}

/** Point `i` removed; null for an anchor (removing it removes the curve). */
export function removePoint(keys: Keyframe[], i: number, stepped = false): Keyframe[] | null {
  if (isAnchor(keys, i)) return null;
  const out = keys.filter((_, j) => j !== i);
  // a removed last step: the end anchor closes the step before it
  return stepped && i === keys.length - 2 ? setValue(out, out.length - 1, out[i - 1].v) : out;
}

/** The bend of the segment starting at point `i`. */
export function setBend(keys: Keyframe[], i: number, bend: number): Keyframe[] {
  const b = Math.max(-1, Math.min(1, bend));
  return keys.map((k, j) => (j === i ? { ...k, bend: b } : k));
}

/**
 * Ascending `beats` with each gap split into `parts` equal steps (the last beat
 * kept): e.g. 4 gives quarter beats, following tempo changes.
 */
export function subdivide(beats: number[], parts: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < beats.length; i++) {
    out.push(beats[i]);
    if (i + 1 === beats.length) break;
    const step = (beats[i + 1] - beats[i]) / parts;
    for (let k = 1; k < parts; k++) out.push(beats[i] + k * step);
  }
  return out;
}

/**
 * The grid (ms) points snap to: the beats split into `parts` (quarter beats) when
 * those are at least `minSpacingMs` apart (far enough on screen to aim at), else
 * the beats themselves.
 */
export function snapGrid(beats: number[], parts: number, minSpacingMs: number): number[] {
  const fine = subdivide(beats, parts);
  const spacing = fine.length > 1 ? fine[1] - fine[0] : 0;
  return spacing >= minSpacingMs ? fine : beats;
}

/** The time of `candidates` nearest to `ms` (itself when there are none). */
export function snapTo(ms: number, candidates: number[]): number {
  let best = ms;
  let gap = Infinity;
  for (const c of candidates) {
    const d = Math.abs(c - ms);
    if (d < gap) {
      gap = d;
      best = c;
    }
  }
  return best;
}
