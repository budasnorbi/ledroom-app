import {
  bendShape,
  cyclePosition,
  fitAutomation,
  isSteppedParam
} from "@backend/nest/features/led/automation";
import type {
  Automation,
  AutomationParam,
  Keyframe,
  Region as LedRegion
} from "@backend/nest/features/led/led.types";
import type { Tempo } from "@backend/nest/features/led/tempo";

/** The bend that runs like the part `from`..`to` (0..1) of a segment bent by `bend`. */
function partOfBend(bend: number, from: number, to: number): number {
  const a = bendShape(from, bend);
  const span = bendShape(to, bend) - a;
  if (!bend || !(span > 0)) return bend;
  // the curve through the part's middle: bendShape(0.5, b) = 0.5^k, k = 1 + 4b
  const middle = (bendShape((from + to) / 2, bend) - a) / span;
  const k = Math.log(bend > 0 ? middle : 1 - middle) / Math.log(0.5);
  return Math.sign(bend) * Math.min(1, Math.max(0, (k - 1) / 4));
}

/** A region's curves cut at `cutMs` (from its start): each half runs as the whole did there. */
function splitAutomation(automation: Automation, cutMs: number, lengthMs: number) {
  const whole = { startMs: 0, endMs: lengthMs };
  const left = fitAutomation(automation, whole, { startMs: 0, endMs: cutMs });
  const right = fitAutomation(automation, whole, { startMs: cutMs, endMs: lengthMs });
  for (const [param, keys] of Object.entries(automation) as [AutomationParam, Keyframe[]][]) {
    // the segment the cut goes through, if any
    const next = keys.findIndex((k) => k.t > cutMs);
    if (next < 1 || isSteppedParam(param)) continue;
    const { t, bend } = keys[next - 1];
    const at = (cutMs - t) / (keys[next].t - t);
    if (!at) continue;
    const bent = (lane: Keyframe[], index: number, part: number) =>
      lane.map((k, i) => (i === index ? { ...k, bend: part } : k));
    // the left half ends with the cut segment and its new end point, the right starts with it
    left[param] = bent(left[param]!, left[param]!.length - 2, partOfBend(bend, 0, at));
    right[param] = bent(right[param]!, 0, partOfBend(bend, at, 1));
  }
  return { left, right };
}

/**
 * `region` cut in two at song time `atMs`, playing the same light as before: the
 * curves are cut, a period fitted to the region stays as long as it is, and the
 * second half goes on in the cycle the first one stops in. Both have their own
 * look (a linked copy's halves are no longer linked). `tempo` null: not known.
 */
export function splitRegion(
  region: LedRegion,
  atMs: number,
  tempo: Tempo | null,
  newId: string
): [LedRegion, LedRegion] {
  const { startMs, endMs, automation } = region;
  const cutMs = atMs - startMs;
  const curves = automation && splitAutomation(automation, cutMs, endMs - startMs);
  const { periodFit, phase, startCycle } = region.effect;
  const effect = { ...region.effect, periodFit: undefined };
  // a fitted period isn't lined up with the bars; without the fit, a phase would be
  if (periodFit && phase !== undefined)
    Object.assign(effect, { phase: undefined, startCycle: startCycle ?? phase });
  const own = { ...region, effect, parentId: undefined };
  const runs = tempo && effect.clock && (effect.period || automation?.period?.length);
  return [
    { ...own, endMs: atMs, automation: curves?.left },
    {
      ...own,
      id: newId,
      startMs: atMs,
      automation: curves?.right,
      effect: runs
        ? {
            // its phase stays: it counts again once startCycle goes (another speed, a saved look)
            ...effect,
            startCycle: cyclePosition(effect, automation, tempo, cutMs, startMs)
          }
        : effect
    }
  ];
}
