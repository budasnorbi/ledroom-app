import type { Region as LedRegion } from "@backend/nest/features/led/led.types";
import { useWavesurferStore } from "../store/wavesurfer.store";

/**
 * Preview start position: the playhead if it is inside the region (so the effect
 * shows the phase it has there), else the region start.
 */
export function previewAnchor(region: LedRegion): {
  regionStartMs: number;
  atMs: number;
  notes?: number[];
} {
  const store = useWavesurferStore.getState();
  const playheadMs = (store.ws?.getCurrentTime() ?? 0) * 1000;
  const inside = playheadMs >= region.startMs && playheadMs < region.endMs;
  const atMs = inside ? playheadMs : region.startMs;
  // Record the anchor so the Stage view can follow the device's preview clock.
  store.setPreviewClock({ regionId: region.id, atMs });
  return {
    regionStartMs: region.startMs,
    atMs,
    notes: region.effect.follow ? region.notes : undefined
  };
}
