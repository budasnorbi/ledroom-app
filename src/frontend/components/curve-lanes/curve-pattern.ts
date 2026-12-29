import { laneValue } from "@backend/nest/features/led/automation";
import type { Keyframe } from "@backend/nest/features/led/led.types";
import { anchored } from "./curve-keys";

/** Points this close (ms) count as the same time: beat times are whole ms, so grid copies drift by ~1. */
export const SAME_TIME_MS = 2;

const sameKey = (a: Keyframe, b: Keyframe) =>
  Math.abs(a.t - b.t) <= SAME_TIME_MS &&
  a.bend === b.bend &&
  JSON.stringify(a.v) === JSON.stringify(b.v);

/** A repeating start of a curve: one cycle, and where its last whole repeat ends. */
export interface CurvePattern {
  periodMs: number;
  /** End (ms in the region) of the drawn repeats: the fill starts here. */
  endMs: number;
  /** The curve with the cycle repeated to the region's end (anchored). */
  filled: Keyframe[];
  /**
   * The curve with the cycle repeated up to `untilMs` (fewer repeats than drawn, down
   * to two, or more), the rest of the curve after it (anchored).
   */
  until: (untilMs: number) => Keyframe[];
}

/**
 * The shortest cycle the curve repeats at least twice from the region's start, when
 * the rest of the region doesn't go on with it; null otherwise. `keys` = anchored
 * points of one lane (curve-keys.ts).
 */
export function findPattern(
  keys: Keyframe[],
  lengthMs: number,
  stepped = false
): CurvePattern | null {
  // a staircase's end anchor only closes the last step: not part of the drawing
  const drawn = stepped ? keys.slice(0, -1) : keys;
  if (drawn.length < 4) return null;
  /** The drawn point like `k`, looked for only around its time: a curve from the music has thousands. */
  const drawnLike = (k: Keyframe) => {
    let i = 0;
    for (let end = drawn.length; i < end;) {
      const mid = (i + end) >> 1;
      if (drawn[mid].t < k.t - SAME_TIME_MS) i = mid + 1;
      else end = mid;
    }
    for (; i < drawn.length && drawn[i].t <= k.t + SAME_TIME_MS; i++)
      if (sameKey(drawn[i], k)) return drawn[i];
    return undefined;
  };
  // a cycle restarts on a point like the first one
  for (let r = 1; r < drawn.length; r++) {
    const period = drawn[r].t;
    // points dragged together on the region's start: repeating those would never end
    if (period <= SAME_TIME_MS) continue;
    if (!sameKey({ ...drawn[r], t: 0 }, drawn[0])) continue;
    const cycle = drawn.slice(0, r);
    if (cycle.length < 2) continue;
    // a flat cycle is no pattern
    if (cycle.every((k) => JSON.stringify(k.v) === JSON.stringify(cycle[0].v))) continue;
    // each repeat starts at its own restart point: beat times are whole ms, so fixed
    // multiples of the first period drift off the drawn points over a few cycles
    let repeats = 1;
    let offset = period;
    for (;;) {
      if (!cycle.every((k) => drawnLike({ ...k, t: k.t + offset }))) break;
      repeats++;
      const next = drawnLike({ ...drawn[0], t: offset + period });
      if (!next) {
        offset += period;
        break;
      }
      offset = next.t;
    }
    if (repeats < 2) continue;
    const endMs = offset;
    // nothing but the repeats before their end: the point after them is at or past it
    const after = drawn[cycle.length * repeats];
    if (after && after.t < endMs - SAME_TIME_MS) continue;
    // the cycle stretched to the repeats' mean period, so a point on its end stays before the next start
    const mean = endMs / repeats;
    const scaled = cycle.map((k) => ({ ...k, t: (k.t * mean) / period }));
    const filled = extendPattern(keys, scaled, mean, lengthMs, lengthMs, stepped, endMs);
    // already repeated to the end (the last repeat maybe cut by the region's end)
    if (filled.length === keys.length && filled.every((k, i) => sameKey(k, keys[i]))) return null;
    return {
      periodMs: mean,
      endMs,
      filled,
      until: (untilMs) =>
        extendPattern(keys, scaled, mean, Math.max(2 * mean, untilMs), lengthMs, stepped, endMs)
    };
  }
  return null;
}

/**
 * `cycle` (points in [0, period)) repeated over [0, untilMs], and the curve `keys` as it
 * was after that, anchored. The rest starts after the drawn repeats (`endMs`): stopped
 * before them, the repeats left out go; past them, the rest goes on from `untilMs`.
 */
function extendPattern(
  keys: Keyframe[],
  cycle: Keyframe[],
  period: number,
  untilMs: number,
  lengthMs: number,
  stepped: boolean,
  endMs: number
): Keyframe[] {
  const until = Math.min(lengthMs, untilMs);
  const out: Keyframe[] = [];
  for (let start = 0; start < until - SAME_TIME_MS; start += period) {
    for (const k of cycle) {
      if (start + k.t < until - SAME_TIME_MS) out.push({ ...k, t: start + k.t });
    }
  }
  if (!stepped) {
    // the pattern's value where it stops (cut mid-cycle)
    const phase = until - Math.floor((until - SAME_TIME_MS) / period) * period;
    const closed = [...cycle, { ...cycle[0], t: period }];
    out.push({ t: until, v: laneValue(closed, phase)!, bend: 0 });
  }
  if (until < lengthMs - SAME_TIME_MS) {
    const restMs = Math.max(until, endMs);
    // the rest's own value where it starts: a joint there (two points, pattern then rest) counts by its later point
    const joint = keys.filter((k) => Math.abs(k.t - restMs) <= SAME_TIME_MS).at(-1);
    out.push({ t: until, v: joint?.v ?? laneValue(keys, restMs, stepped)!, bend: 0 });
    out.push(...keys.filter((k) => k.t > restMs + SAME_TIME_MS));
  }
  return anchored(out, lengthMs, stepped);
}
