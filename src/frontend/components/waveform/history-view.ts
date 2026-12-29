import type WaveSurfer from "wavesurfer.js";
import type RegionsPlugin from "wavesurfer.js/dist/plugins/regions.js";
import { useDjStore } from "../../store/dj.store";
import { useWavesurferStore } from "../../store/wavesurfer.store";
import { setHistoryApplier } from "../../utils/region-history";
import type { regionEdits } from "./region-edits";
import type { regionSaves } from "./region-saves";

/** After undo/redo, its regions are saved once more after this delay (ms), past every edit debounce. */
export const HISTORY_RESAVE_MS = 400;

/** Undo / redo of regions: save the step and bring the waveform's regions in line. */
export function showHistory(
  ws: WaveSurfer,
  regionsPlugin: RegionsPlugin,
  { save, remove }: ReturnType<typeof regionSaves>,
  { addRegion, settle }: ReturnType<typeof regionEdits>,
  paintGroupFrame: () => void,
  previewAt: (atMs: number) => void
): void {
  const { setSelectedRegion } = useWavesurferStore.getState();
  setHistoryApplier((from, to, stored) => {
    // originals first: the backend plays no copy whose original it doesn't have yet; of those
    // the new ones first: a split done again shortens its first half once the second is there
    const changed = Object.values(stored ? {} : to)
      .filter((r) => from[r.id] !== r)
      .sort(
        (a, b) =>
          Number(!!a.parentId) - Number(!!b.parentId) || Number(a.id in from) - Number(b.id in from)
      );
    for (const r of changed) save(r);
    // An edit's debounced save (editor, curve lanes) may still be pending and would
    // overwrite the undone state: save it again once those have fired.
    setTimeout(() => {
      const now = useWavesurferStore.getState().ledRegions;
      for (const r of changed) if (now[r.id] === r) save(r);
    }, HISTORY_RESAVE_MS);
    for (const id of Object.keys(from)) {
      if (!to[id]) remove(id);
    }
    const shown = new Map(regionsPlugin.getRegions().map((r) => [r.id, r]));
    for (const [id, region] of shown) {
      if (to[id]) continue;
      if (useWavesurferStore.getState().selectedRegion?.id === id) setSelectedRegion(null);
      region.remove();
    }
    for (const r of Object.values(to)) {
      const start = r.startMs / 1000;
      const end = r.endMs / 1000;
      const region = shown.get(r.id);
      if (!region) addRegion(r.id, start, end);
      else if (region.start !== start || region.end !== end) {
        region.setOptions({ start, end });
        settle(region);
      }
    }
    paintGroupFrame();
    // paused: the strips and the stage show the undone state
    if (!ws.isPlaying() && !useDjStore.getState().enabled) previewAt(ws.getCurrentTime() * 1000);
  });
}
