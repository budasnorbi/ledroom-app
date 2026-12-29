import { MAX_REGION_LAYER } from "@backend/nest/features/led/led.constants";
import { toast } from "sonner";
import type WaveSurfer from "wavesurfer.js";
import type { Region } from "wavesurfer.js/dist/plugins/regions.js";
import { useWavesurferStore } from "../../store/wavesurfer.store";
import { gapOnLayer, laneAtY, laneCount, layerForNewRegion } from "../../utils/region-lanes";
import { nearestIndex, type beatSnap } from "./beat-snap";
import { MIN_FREE_LENGTH_S, type regionEdits } from "./region-edits";

/**
 * Double-click in a lane (layer row): a new one-bar region there on the nearest
 * beat, fitted into the lane's gap. Over a region, the new one goes to the
 * lowest free layer above it (blended over it on the strip), so a second lane
 * can be started without dragging regions over each other.
 */
export function newRegionOnDoubleClick(
  ws: WaveSurfer,
  beatInterval: number,
  { beatTimes, snapTime }: ReturnType<typeof beatSnap>,
  { addRegion, persistRegion }: ReturnType<typeof regionEdits>,
  selectRegion: (region: Region) => void
): void {
  ws.on("dblclick", (relativeX, relativeY) => {
    const duration = ws.getDuration();
    const time = relativeX * duration;
    const { ledRegions } = useWavesurferStore.getState();
    const lane = laneAtY(relativeY, laneCount(ledRegions));
    const layer = layerForNewRegion(ledRegions, lane, time * 1000);
    if (layer === null) {
      toast.error(`Every layer is taken there (${MAX_REGION_LAYER + 1} regions at once at most)`);
      return;
    }
    const gap = gapOnLayer(ledRegions, layer, time * 1000, duration * 1000);
    const prevEnd = gap.fromMs / 1000;
    const nextStart = gap.toMs / 1000;

    let start = Math.max(prevEnd, snapTime(time, false));
    // snapped onto the next region: from the beat before it
    const latest = nextStart - MIN_FREE_LENGTH_S;
    if (start > latest) start = Math.max(prevEnd, beatTimes.findLast((t) => t <= latest) ?? 0);
    const startIndex = beatTimes.length ? nearestIndex(beatTimes, start) : -1;
    const barEnd =
      startIndex >= 0 && startIndex + 4 < beatTimes.length
        ? beatTimes[startIndex + 4]
        : start + beatInterval * 4;
    const end = Math.min(nextStart, barEnd);
    if (!(end - start >= MIN_FREE_LENGTH_S)) return;

    const region = addRegion(crypto.randomUUID(), start, end);
    if (!persistRegion(region, layer)) {
      region.remove();
      return;
    }
    selectRegion(region);
  });
}
