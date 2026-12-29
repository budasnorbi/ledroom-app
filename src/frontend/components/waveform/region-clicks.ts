import type WaveSurfer from "wavesurfer.js";
import type RegionsPlugin from "wavesurfer.js/dist/plugins/regions.js";
import { useWavesurferStore } from "../../store/wavesurfer.store";
import type { regionSelection } from "./region-selection";

/** Clicks on regions: selecting one, several or a group. Returns the cleanup. */
export function regionClicks(
  ws: WaveSurfer,
  regionsPlugin: RegionsPlugin,
  { selectRegion, groupOf, pickByHand }: ReturnType<typeof regionSelection>,
  movedGroup: () => boolean
): () => void {
  // A click on a region selects it and seeks to the clicked spot (the waveform's own
  // click handler); Alt + click selects it and puts the playhead at its start.
  // The Alt release after such a click must not toggle the hidden menu bar.
  let swallowAltUp = false;
  const handleKeyUp = (e: KeyboardEvent) => {
    if (e.key !== "Alt" || !swallowAltUp) return;
    swallowAltUp = false;
    e.preventDefault();
  };
  regionsPlugin.on("region-clicked", (region, e) => {
    pickByHand(region.id);
    if (movedGroup()) return; // the release of a moved selection: it stays selected
    const store = useWavesurferStore.getState();
    // Ctrl + click: add the region to the selection, or take it out
    if (e.ctrlKey || e.metaKey) {
      e.stopPropagation();
      const has = store.selectedIds.includes(region.id);
      const ids = has
        ? store.selectedIds.filter((id) => id !== region.id)
        : [...store.selectedIds, region.id];
      const primary = has
        ? (regionsPlugin.getRegions().find((r) => r.id === ids[ids.length - 1]) ?? null)
        : region;
      store.setSelection(primary, ids);
      return;
    }
    // Shift + click: every region from the selected one to this one
    if (e.shiftKey && store.selectedRegion && store.selectedRegion.id !== region.id) {
      e.stopPropagation();
      const from = Math.min(store.selectedRegion.start, region.start);
      const to = Math.max(store.selectedRegion.start, region.start);
      const ids = regionsPlugin
        .getRegions()
        .filter((r) => r.start >= from && r.start <= to)
        .map((r) => r.id);
      store.setSelection(region, ids);
      return;
    }
    if (e.altKey) {
      e.stopPropagation();
      swallowAltUp = true;
      if (store.selectedIds.length > 1) store.setSelection(region, [region.id]);
      else selectRegion(region);
      ws.setTime(region.start);
      return;
    }
    // a grouped region: its whole group (Alt + click above picks just the one)
    const group = groupOf(region.id);
    if (group.length > 1) {
      store.setSelection(region, group);
      return;
    }
    if (store.selectedRegion?.id === region.id && store.selectedIds.length <= 1) return;
    // a plain click on one of several selected: just that one (selectRegion keeps the
    // selection when the region is already its primary)
    if (store.selectedIds.length > 1) store.setSelection(region, [region.id]);
    else selectRegion(region);
  });

  window.addEventListener("keyup", handleKeyUp);
  return () => window.removeEventListener("keyup", handleKeyUp);
}
