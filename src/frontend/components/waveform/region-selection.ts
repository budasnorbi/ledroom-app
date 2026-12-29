import type { Region as LedRegion } from "@backend/nest/features/led/led.types";
import type WaveSurfer from "wavesurfer.js";
import type RegionsPlugin from "wavesurfer.js/dist/plugins/regions.js";
import type { Region } from "wavesurfer.js/dist/plugins/regions.js";
import { useWavesurferStore } from "../../store/wavesurfer.store";
import { isPicking, isTextField } from "../../utils/shortcut-target";
import { curveDrag } from "../../utils/timeline-view";
import { TIME_ROUNDING_MS } from "./transport";

/** Which region is selected: the one the playhead enters, or the one picked by hand. */
export function regionSelection(
  ws: WaveSurfer,
  regionsPlugin: RegionsPlugin,
  setFollow: (on: boolean) => void
) {
  /** Ids of the regions grouped with `id` (itself included); just it when ungrouped. */
  const groupOf = (id: string): string[] => {
    const { ledRegions } = useWavesurferStore.getState();
    const groupId = ledRegions[id]?.groupId;
    if (!groupId) return [id];
    return Object.values(ledRegions)
      .filter((r) => r.groupId === groupId)
      .map((r) => r.id);
  };

  const selectRegion = (region: Region) => {
    if (useWavesurferStore.getState().selectedRegion?.id === region.id) return;
    useWavesurferStore.getState().setSelectedRegion(region);
  };

  // The region the playhead enters becomes the selected one (playback, seeking,
  // DJ mode). Only on entering: a region picked by hand stays selected while the
  // playhead is in it, even as regions of other lanes start over it, then until the
  // playhead reaches the next one. Overlapping regions: the one that started last.
  let regionUnderCursor: string | null = null;
  /** The region last clicked (picked by hand), until the playhead selects another one. */
  let handPicked: string | null = null;
  ws.on("timeupdate", (timeS) => {
    // a name or number being typed belongs to the region it was started in
    if (isTextField(document.activeElement) || isPicking(document.activeElement)) return;
    if (curveDrag.active) return; // its lanes must stay under the pointer
    const t = timeS * 1000 + TIME_ROUNDING_MS;
    let hit: LedRegion | null = null;
    for (const r of Object.values(useWavesurferStore.getState().ledRegions)) {
      if (t >= r.startMs && t < r.endMs && (!hit || r.startMs > hit.startMs)) hit = r;
    }
    const id = hit?.id ?? null;
    if (id === regionUnderCursor) return;
    regionUnderCursor = id;
    const { selectedIds, selectedRegion, ledRegions } = useWavesurferStore.getState();
    // a selection of several regions (Ctrl / Shift + click) stays
    if (selectedIds.length > 1) return;
    const picked = selectedRegion ? ledRegions[selectedRegion.id] : undefined;
    if (picked?.id === handPicked && picked && t >= picked.startMs && t < picked.endMs) return;
    handPicked = null;
    const region = id ? regionsPlugin.getRegions().find((r) => r.id === id) : undefined;
    if (region) selectRegion(region);
  });

  /** Selects the next (1) or previous (-1) region by start; with none selected, from the playhead. */
  const selectNeighbour = (step: 1 | -1) => {
    const { selectedRegion, setSelection } = useWavesurferStore.getState();
    const { ledRegions } = useWavesurferStore.getState();
    const layer = (r: Region) => ledRegions[r.id]?.layer ?? 0;
    const all = regionsPlugin.getRegions().sort((a, b) => a.start - b.start || layer(a) - layer(b));
    const now = ws.getCurrentTime();
    const region = selectedRegion
      ? all[all.findIndex((r) => r.id === selectedRegion.id) + step]
      : step > 0
        ? all.find((r) => r.start >= now)
        : all.findLast((r) => r.start < now);
    if (!region) return;
    handPicked = region.id;
    setSelection(region, [region.id]);
    // scrolled into view when its start is outside it
    const x = (region.start / (ws.getDuration() || 1)) * ws.getWrapper().clientWidth;
    const from = ws.getScroll();
    if (x >= from && x < from + ws.getWidth()) return;
    setFollow(false);
    ws.setScroll(Math.max(0, x - ws.getWidth() / 4));
  };

  return {
    selectRegion,
    groupOf,
    selectNeighbour,
    /** The region was picked by hand: it stays selected while the playhead is in it. */
    pickByHand: (id: string) => {
      handPicked = id;
    }
  };
}
