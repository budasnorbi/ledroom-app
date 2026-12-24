import type { Region as LedRegion } from "@backend/nest/features/led/led.types";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { trpcClient } from "./trpc";

/**
 * Paused: shows the still frame at the playhead if that is inside the region, else at the
 * region's start, on the strips and the stage. Every region on air then is in it, as saved.
 */
export function previewRegion(region: LedRegion): void {
  const store = useWavesurferStore.getState();
  const playheadMs = (store.ws?.getCurrentTime() ?? 0) * 1000;
  const inside = playheadMs >= region.startMs && playheadMs < region.endMs;
  const atMs = inside ? playheadMs : region.startMs;
  // Record the anchor so the Stage view can follow the device's preview clock.
  store.setPreviewClock({ regionId: region.id, atMs });
  trpcClient.ledPreviewAt.mutate({ timeMs: atMs }).catch((err: unknown) => console.error(err));
}
