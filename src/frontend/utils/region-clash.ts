import type { Region as LedRegion } from "@backend/nest/features/led/led.types";
import { MAX_REGION_LAYER } from "@backend/nest/features/led/led.constants";

/**
 * Regions must not overlap on the same layer: every region plays on the whole
 * scene, and the scheduler gives a layer to one region at a time. Regions on
 * different layers may overlap (layers are blended on the strips). A region placed
 * over another one goes to a free layer (see freeLayer), so both play, blended.
 */
const sameLayer = (a: Pick<LedRegion, "layer">, b: Pick<LedRegion, "layer">) =>
  (a.layer ?? 0) === (b.layer ?? 0);

/**
 * Regions touching within this (ms) don't overlap: region times are sums of
 * fractional beat times rounded to whole ms on the way, so a region pasted or
 * moved next to another can start a millisecond or two before the other ends.
 * Less than one LED frame, so nobody sees the two share it.
 */
const TOUCH_MS = 5;

/** Where a region sits: all `clashes` needs (linked copies, which carry no look, have it too). */
type RegionPlacement = Pick<LedRegion, "id" | "startMs" | "endMs" | "layer">;

/** Whether `region` placed on its layer would overlap another region there. */
export function clashes(
  regions: Record<string, RegionPlacement>,
  region: RegionPlacement
): boolean {
  return Object.values(regions).some(
    (r) =>
      r.id !== region.id &&
      sameLayer(region, r) &&
      r.startMs < region.endMs - TOUCH_MS &&
      r.endMs > region.startMs + TOUCH_MS
  );
}

/**
 * Regions moved down to the lowest layer free for them (only those that move), so
 * a region that no longer overlaps anything sits on the base lane: a region on an
 * upper layer only stays there while it overlaps another one. A region stays above
 * the overlapping regions it was above (the strip blends upper layers over lower
 * ones), and none moves up. A Darken region stays: on the base lane it would shine.
 */
export function packLayers(regions: Record<string, LedRegion>): LedRegion[] {
  const order = Object.values(regions).sort(
    (a, b) => (a.layer ?? 0) - (b.layer ?? 0) || a.startMs - b.startMs
  );
  const placed: Record<string, LedRegion> = {};
  const moved: LedRegion[] = [];
  for (const r of order) {
    const own = r.layer ?? 0;
    if (r.effect.blend === "darken") {
      placed[r.id] = r;
      continue;
    }
    // above every overlapping region that was below it
    let layer = 0;
    for (const p of Object.values(placed)) {
      const below = (regions[p.id].layer ?? 0) < own;
      if (below && clashes({ [p.id]: p }, { ...r, layer: p.layer }))
        layer = Math.max(layer, (p.layer ?? 0) + 1);
    }
    // free among the regions placed so far and the others where they are now
    const current = { ...regions, ...placed };
    while (layer < own && clashes(current, { ...r, layer })) layer++;
    const next = layer < own ? { ...r, layer: layer || undefined } : r;
    placed[r.id] = next;
    if (next !== r) moved.push(next);
  }
  return moved;
}

/**
 * The layer `region` can play on without overlapping another region there: its
 * own layer when that is free, else the lowest free one, none below `floor`; null
 * when every layer is taken at that time. A Darken region of an upper layer never goes
 * to the base lane: there it would shine.
 */
export function freeLayer(
  regions: Record<string, LedRegion>,
  region: RegionPlacement & { effect?: Pick<LedRegion["effect"], "blend"> },
  floor = 0
): number | null {
  if (region.layer && region.effect?.blend === "darken") floor = Math.max(floor, 1);
  const own = Math.max(floor, region.layer ?? 0);
  if (own <= MAX_REGION_LAYER && !clashes(regions, { ...region, layer: own })) return own;
  for (let layer = floor; layer <= MAX_REGION_LAYER; layer++)
    if (layer !== own && !clashes(regions, { ...region, layer })) return layer;
  return null;
}
