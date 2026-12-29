import type { Region as LedRegion } from "@backend/nest/features/led/led.types";
import type { Rgb } from "@backend/nest/features/led/led.types";
import { alignToBars, fitAutomation, fitPeriod } from "@backend/nest/features/led/automation";
import { MAX_REGION_LAYER } from "@backend/nest/features/led/led.constants";
import { copyParent, promoteChildren } from "@backend/nest/features/led/region-links";
import { bpmOver } from "@backend/nest/features/led/tempo";
import { DEFAULT_WLED_EFFECT } from "@render/utils/wled-fxdata";
import { toast } from "sonner";
import type RegionsPlugin from "wavesurfer.js/dist/plugins/regions.js";
import type { Region } from "wavesurfer.js/dist/plugins/regions.js";
import { useWavesurferStore } from "../../store/wavesurfer.store";
import { clashes, freeLayer, packLayers } from "../../utils/region-clash";
import { undoOfLast } from "../../utils/region-history";
import { labelRegion, paintHead, REGION_SEAM, regionColor, styleHandles } from "./region-look";
import type { regionOutlines } from "./region-outlines";
import type { regionSaves } from "./region-saves";

/** How long the "Region deleted" toast (with Undo) stays. */
const UNDO_TOAST_MS = 6000;

/** Max time between the two right-clicks of a "double right-click" (region delete). */
const DOUBLE_RIGHT_CLICK_MS = 400;

const EDITS_AFTER = "Other edits came after it: go back with Ctrl+Z";

/** Shortest region allowed while snapping is bypassed (Shift held), in seconds. */
export const MIN_FREE_LENGTH_S = 0.05;

/** The song open in the player, as its parts share it. */
export interface OpenSong {
  songId: string;
  /** Another song is open by now. */
  disposed: boolean;
  /** Its regions are on the waveform. */
  loaded: boolean;
  /** How many shows made outside the editor replaced the open one. */
  replacements: number;
}

/** Adds, saves, moves back and deletes regions, on the waveform and in the store alike. */
export function regionEdits(
  regionsPlugin: RegionsPlugin,
  open: OpenSong,
  newColors: () => [Rgb, Rgb, Rgb],
  { save, remove }: ReturnType<typeof regionSaves>,
  { showGroupOf, refreshLinks, layoutRegionRows }: ReturnType<typeof regionOutlines>,
  selectRegion: (region: Region) => void
) {
  const { songId } = open;
  const { setSelectedRegion } = useWavesurferStore.getState();
  /**
   * Save a region's current times (and its effect, or a default one when new). A
   * region now over another one on its layer goes to a free layer (blended on the
   * strip); false, and nothing saved, when every layer is taken there. A new
   * region starts on `newLayer` (the lane it was made in) when that is free.
   */
  const persistRegion = (region: Region, newLayer = 0): boolean => {
    const store = useWavesurferStore.getState();
    const existing: LedRegion | undefined = store.ledRegions[region.id];
    const data: LedRegion = {
      ...(existing ?? {
        label: `Region ${Object.keys(store.ledRegions).length + 1}`,
        layer: newLayer || undefined,
        effect: { ...DEFAULT_WLED_EFFECT, col: newColors() }
      }),
      id: region.id,
      songId,
      startMs: region.start * 1000,
      endMs: region.end * 1000
    };
    if (existing?.automation) {
      data.automation = fitAutomation(existing.automation, existing, data);
    }
    data.effect = fitPeriod(data.effect, data.endMs - data.startMs, bpmOver(store, data));
    data.effect = alignToBars(data.effect, data.startMs, store.beatTimesMs, store.barTimesMs[0]);
    const layer = freeLayer(store.ledRegions, data);
    if (layer === null) {
      toast.error(`Every layer is taken there (${MAX_REGION_LAYER + 1} regions at once at most)`);
      return false;
    }
    data.layer = layer || undefined;
    store.setLedRegion(data);
    save(data);
    return true;
  };

  /** Position of each region before the current gesture, to detect real changes. */
  const settled = new WeakMap<Region, { start: number; end: number }>();
  const settle = (region: Region) => settled.set(region, { start: region.start, end: region.end });

  /** Saves regions as they are in the store. */
  const saveNow = (regions: Region[]) => {
    const { ledRegions } = useWavesurferStore.getState();
    for (const { id } of regions) if (ledRegions[id]) save(ledRegions[id]);
  };

  /** A move no layer has room for: every region of it back where, and on the layer, it was. */
  const putBack = (
    moved: { region: Region; before?: { start: number; end: number }; data?: LedRegion }[]
  ) => {
    for (const { region, before, data } of moved) {
      if (before) region.setOptions(before);
      if (data) useWavesurferStore.getState().setLedRegion(data);
      settle(region);
    }
    saveNow(moved.map((m) => m.region));
  };

  /**
   * After originals were deleted: each one's earliest remaining linked copy
   * takes over as the original, the other copies link to it (saved; the backend
   * does the same if it gets the delete first).
   */
  const promoteOrphans = (deletedIds: string[]): boolean => {
    const store = useWavesurferStore.getState();
    const updates = deletedIds.flatMap((id) =>
      promoteChildren(Object.values(useWavesurferStore.getState().ledRegions), id)
    );
    if (!updates.length) return false;
    store.setLedRegions({
      ...store.ledRegions,
      ...Object.fromEntries(updates.map((r) => [r.id, r]))
    });
    for (const r of updates) save(r);
    return true;
  };

  /**
   * Regions that no longer overlap anything on their upper layer move down
   * (packLayers()): an upper lane only holds regions overlapping another one.
   * Saved; part of the edit's undo step. Returns the moved regions as they were.
   */
  const repack = (): LedRegion[] => {
    const store = useWavesurferStore.getState();
    const moved = packLayers(store.ledRegions);
    if (!moved.length) return [];
    const before = moved.map((r) => store.ledRegions[r.id]);
    store.setLedRegions({
      ...store.ledRegions,
      ...Object.fromEntries(moved.map((r) => [r.id, r]))
    });
    for (const r of moved) save(r);
    return before;
  };

  /** A toast's Undo of the change just made (call it after the change). */
  const undoAction = () => {
    const undoIt = undoOfLast();
    return () => {
      if (!open.disposed && !undoIt()) toast(EDITS_AFTER);
    };
  };

  const deleteRegion = (region: Region) => {
    const store = useWavesurferStore.getState();
    const data: LedRegion | undefined = store.ledRegions[region.id];
    const { id, start, end } = region;
    if (store.selectedRegion?.id === region.id) setSelectedRegion(null);
    region.remove();
    store.removeLedRegion(region.id);
    // the copies of a deleted original: one step with the delete, Undo brings all back
    const promoted = promoteOrphans([id]);
    const lowered = repack();
    if (promoted) {
      remove(id);
      toast("Original deleted: its longest linked copy is the original now", {
        duration: UNDO_TOAST_MS,
        action: { label: "Undo", onClick: undoAction() }
      });
      return;
    }
    remove(region.id);

    const before = open.replacements;
    toast("Region deleted", {
      duration: UNDO_TOAST_MS,
      action: {
        label: "Undo",
        onClick: () => {
          if (open.disposed) return; // another song is loaded by now
          // its show was replaced: the region would be mixed into the new one
          if (open.replacements !== before) return void toast(EDITS_AFTER);
          if (useWavesurferStore.getState().ledRegions[id]) return; // back already (Ctrl+Z)
          // regions that moved down when it went go back up (unless edited since), so
          // the restored region is under them again, not blended over them
          for (const was of lowered) {
            const now = useWavesurferStore.getState().ledRegions[was.id];
            if (!now || now.layer === was.layer) continue;
            const back = { ...now, layer: was.layer };
            if (clashes(useWavesurferStore.getState().ledRegions, back)) continue;
            useWavesurferStore.getState().setLedRegion(back);
            save(back);
          }
          const layer = data ? freeLayer(useWavesurferStore.getState().ledRegions, data) : 0;
          if (layer === null) {
            toast.error("Can't restore: every layer is taken there now");
            return;
          }
          // Same id, times and effect, so it is the same region again.
          const restored = addRegion(id, start, end);
          if (data) {
            const back = {
              ...data,
              layer: layer || undefined,
              // its original may be gone, or a copy itself, by now
              parentId: data.parentId && copyParent(data, useWavesurferStore.getState().ledRegions)
            };
            useWavesurferStore.getState().setLedRegion(back);
            save(back);
          } else persistRegion(restored);
          selectRegion(restored);
        }
      }
    });
  };

  /** Deletes several regions at once; one undo step (and the toast's Undo) brings them back. */
  const deleteRegions = (ids: string[]) => {
    const store = useWavesurferStore.getState();
    setSelectedRegion(null);
    for (const region of regionsPlugin.getRegions()) {
      if (!ids.includes(region.id)) continue;
      region.remove();
      store.removeLedRegion(region.id);
      remove(region.id);
    }
    promoteOrphans(ids);
    repack();
    toast(`${ids.length} regions deleted`, {
      duration: UNDO_TOAST_MS,
      action: { label: "Undo", onClick: undoAction() }
    });
  };

  const addRegion = (id: string, start: number, end: number) => {
    const region = regionsPlugin.addRegion({
      id,
      start,
      end,
      color: regionColor(id),
      drag: true,
      resize: true
    });
    styleHandles(region);
    if (region.element) region.element.style.boxShadow = REGION_SEAM;
    paintHead(region, false);
    settle(region);
    labelRegion(region, useWavesurferStore.getState().ledRegions[id]);
    // the link group under the pointer gets outlined
    region.element?.addEventListener("mouseenter", () => showGroupOf(region.id));
    region.element?.addEventListener("mouseleave", () => showGroupOf(null));
    refreshLinks();
    layoutRegionRows();
    // Double right-click deletes the region (the browser context menu is suppressed on regions).
    let lastRightClick = 0;
    region.element?.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const now = performance.now();
      if (now - lastRightClick < DOUBLE_RIGHT_CLICK_MS) deleteRegion(region);
      lastRightClick = now;
    });
    return region;
  };

  return {
    persistRegion,
    settled,
    settle,
    saveNow,
    putBack,
    repack,
    undoAction,
    deleteRegion,
    deleteRegions,
    addRegion
  };
}
