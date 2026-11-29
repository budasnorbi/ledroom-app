import type { Region as LedRegion } from "@backend/nest/features/led/led.types";
import { MAX_REGION_LAYER } from "@backend/nest/features/led/led.constants";
import { clashes } from "./region-clash";

/**
 * The waveform's region lanes: one row per layer in use (the base layer on top),
 * as WavesurferPlayer lays the regions out.
 */

/** Rows the waveform shows: the base layer and every layer a region is on. */
export function laneCount(regions: Record<string, LedRegion>): number {
  return 1 + Math.max(0, ...Object.values(regions).map((r) => r.layer ?? 0));
}

/** The layer of the lane at `relativeY` (0 = top, 1 = bottom) of the waveform. */
export function laneAtY(relativeY: number, rows: number): number {
  return Math.min(rows - 1, Math.max(0, Math.floor(relativeY * rows)));
}

/**
 * Where a double-click at song time `ms` in the lane of `layer` makes a region:
 * that layer when nothing plays there then, else the lowest free layer above it
 * (a region over another one, blended on the strip); null when none is free.
 */
export function layerForNewRegion(
  regions: Record<string, LedRegion>,
  layer: number,
  ms: number,
  track: Pick<LedRegion, "deviceId" | "segId" | "allStrips">
): number | null {
  const at = { id: "", startMs: ms, endMs: ms + 1, ...track };
  for (let l = layer; l <= MAX_REGION_LAYER; l++) {
    if (!clashes(regions, { ...at, layer: l })) return l;
  }
  return null;
}

/**
 * The gap around `ms` on `layer`: from the end of the region before it to the
 * start of the one after it (the song's bounds without them).
 */
export function gapOnLayer(
  regions: Record<string, LedRegion>,
  layer: number,
  ms: number,
  track: Pick<LedRegion, "deviceId" | "segId" | "allStrips">,
  durationMs: number
): { fromMs: number; toMs: number } {
  // the lane's regions on this track: a region of the same times would overlap them
  const lane = Object.values(regions).filter((r) =>
    clashes({ [r.id]: r }, { id: "", startMs: r.startMs, endMs: r.endMs, ...track, layer })
  );
  return {
    fromMs: Math.max(0, ...lane.filter((r) => r.endMs <= ms).map((r) => r.endMs)),
    toMs: Math.min(durationMs, ...lane.filter((r) => r.startMs >= ms).map((r) => r.startMs))
  };
}
