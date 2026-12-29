import type WaveSurfer from "wavesurfer.js";
import type RegionsPlugin from "wavesurfer.js/dist/plugins/regions.js";
import type { Region } from "wavesurfer.js/dist/plugins/regions.js";
import { useWavesurferStore } from "../../store/wavesurfer.store";
import { nearestIndex, type beatSnap } from "./beat-snap";
import type { regionEdits } from "./region-edits";

/**
 * Moves `region` a beat (bar) along the grid, the other selected regions by the
 * same time; the selection stays inside the song as a whole. Every one back
 * where it was when one of them finds no free layer.
 */
export function regionNudge(
  ws: WaveSurfer,
  regionsPlugin: RegionsPlugin,
  { gridTimes }: ReturnType<typeof beatSnap>,
  { persistRegion, putBack, repack, settle }: ReturnType<typeof regionEdits>
) {
  return (region: Region, steps: number, bars: boolean) => {
    const times = gridTimes(bars);
    if (!times.length) return;
    const { selectedIds } = useWavesurferStore.getState();
    const moved = regionsPlugin
      .getRegions()
      .filter((r) => r === region || selectedIds.includes(r.id));
    const index = Math.max(
      0,
      Math.min(times.length - 1, nearestIndex(times, region.start) + steps)
    );
    const lo = -Math.min(...moved.map((r) => r.start));
    const hi = ws.getDuration() - Math.max(...moved.map((r) => r.end));
    const delta = Math.max(lo, Math.min(hi, times[index] - region.start));
    // at the song's edges the nearest line may lie the other way
    if (delta * steps <= 0) return;
    // from the front of the move: none meets a selected one that is still to be moved
    moved.sort((a, b) => (b.start - a.start) * Math.sign(delta));
    const { ledRegions } = useWavesurferStore.getState();
    const before = moved.map((r) => ({
      region: r,
      before: { start: r.start, end: r.end },
      data: ledRegions[r.id]
    }));
    for (const r of moved) r.setOptions({ start: r.start + delta, end: r.end + delta });
    if (!moved.every((r) => persistRegion(r))) putBack(before);
    else repack();
    for (const r of moved) settle(r);
  };
}
