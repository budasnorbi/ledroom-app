import type { Region as LedRegion } from "@backend/nest/features/led/led.types";
import { MAX_REGION_LAYER } from "@backend/nest/features/led/led.constants";
import { playsOn } from "@backend/nest/features/led/region-targets";

/**
 * Regions must not overlap on the same strip segment and layer: the scheduler
 * gives a segment's layer to one region at a time. Regions on different segments
 * or layers may overlap (layers are blended on the strip); a region on all strips
 * shares its segment with every device's regions there, and a region on all
 * segments shares every segment of its strip. A region placed over
 * another one goes to a free layer (see freeLayer), so both play, blended.
 */
const sameTrack = (
  a: Pick<LedRegion, "deviceId" | "segId" | "allStrips" | "allSegments" | "layer">,
  b: Pick<LedRegion, "deviceId" | "segId" | "allStrips" | "allSegments" | "layer">
) =>
  (a.segId === b.segId || !!a.allSegments || !!b.allSegments) &&
  (a.layer ?? 0) === (b.layer ?? 0) &&
  (playsOn(a, b.deviceId) || playsOn(b, a.deviceId));

/**
 * Regions touching within this (ms) don't overlap: region times are sums of
 * fractional beat times rounded to whole ms on the way, so a region pasted or
 * moved next to another can start a millisecond or two before the other ends.
 * Less than one LED frame, so nobody sees the two share it.
 */
const TOUCH_MS = 5;

/** Where a region sits: all `clashes` needs (linked copies, which carry no look, have it too). */
type RegionPlacement = Pick<
  LedRegion,
  "id" | "startMs" | "endMs" | "deviceId" | "segId" | "allStrips" | "allSegments" | "layer"
>;

/** Whether `region` placed on device/segment/layer would overlap another region there. */
export function clashes(
  regions: Record<string, RegionPlacement>,
  region: RegionPlacement
): boolean {
  return Object.values(regions).some(
    (r) =>
      r.id !== region.id &&
      sameTrack(region, r) &&
      r.startMs < region.endMs - TOUCH_MS &&
      r.endMs > region.startMs + TOUCH_MS
  );
}

/**
 * Regions moved down to the lowest layer free for them (only those that move), so
 * a region that no longer overlaps anything sits on the base lane: a region on an
 * upper layer only stays there while it overlaps another one. A region stays above
 * the overlapping regions it was above (the strip blends upper layers over lower
 * ones), and none moves up.
 */
export function packLayers(regions: Record<string, LedRegion>): LedRegion[] {
  const order = Object.values(regions).sort(
    (a, b) => (a.layer ?? 0) - (b.layer ?? 0) || a.startMs - b.startMs
  );
  const placed: Record<string, LedRegion> = {};
  const moved: LedRegion[] = [];
  for (const r of order) {
    const own = r.layer ?? 0;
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
 * own layer when that is free, else the lowest free one; null when every layer is
 * taken at that time.
 */
export function freeLayer(
  regions: Record<string, LedRegion>,
  region: Pick<
    LedRegion,
    "id" | "startMs" | "endMs" | "deviceId" | "segId" | "allStrips" | "allSegments" | "layer"
  >
): number | null {
  const own = region.layer ?? 0;
  if (!clashes(regions, region)) return own;
  for (let layer = 0; layer <= MAX_REGION_LAYER; layer++)
    if (layer !== own && !clashes(regions, { ...region, layer })) return layer;
  return null;
}
