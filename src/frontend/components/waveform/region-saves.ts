import type { Region as LedRegion } from "@backend/nest/features/led/led.types";
import { trpcClient } from "@render/utils/trpc";
import { saveFailed } from "../../utils/save-failed";

/** Saves the regions edited in the timeline, one request per edit. */
export function regionSaves() {
  /** Regions to save (null: to delete), by id. */
  const unsaved = new Map<string, LedRegion | null>();
  /** A show made outside is on its way here: what is edited until then is of the old one. */
  let replacing = false;
  const flush = () => {
    if (replacing || !unsaved.size) return;
    const regions = [...unsaved.values()].filter((r) => r !== null);
    const deleteIds = [...unsaved.keys()].filter((id) => !unsaved.get(id));
    unsaved.clear();
    trpcClient.ledSaveRegions.mutate({ regions, deleteIds }).catch(saveFailed);
  };
  /** What one edit changes is saved as one: half of a split alone would overlap the whole. */
  const saveSoon = (id: string, data: LedRegion | null) => {
    if (!unsaved.size) queueMicrotask(flush);
    unsaved.set(id, data);
  };
  const save = (region: LedRegion) => saveSoon(region.id, region);
  const remove = (id: string) => saveSoon(id, null);

  return {
    save,
    remove,
    /** Edits wait: the show they belong to may be replaced. */
    hold: () => {
      replacing = true;
    },
    /** The show stays: what waited is saved. */
    release: () => {
      replacing = false;
      flush();
    },
    /** The show was replaced: what waited is dropped. */
    discard: () => {
      replacing = false;
      unsaved.clear();
    }
  };
}
