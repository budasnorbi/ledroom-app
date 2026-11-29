import type { Region as LedRegion } from "@backend/nest/features/led/led.types";
import { childrenOf } from "@backend/nest/features/led/region-links";

/**
 * Link edits (see region-links.ts), as the regions that change: the caller puts
 * them in the store (which re-fits linked copies) and saves them.
 */

/** Every linked copy of `originalId` unlinked, each keeping the look it shows. */
export function unlinkAllCopies(
  regions: Record<string, LedRegion>,
  originalId: string
): LedRegion[] {
  return childrenOf(Object.values(regions), originalId).map((r) => ({ ...r, parentId: undefined }));
}

/**
 * Regions `ids` linked to `sourceId` (they take its look); a linked copy among
 * them links to its new original, and so do the copies of an original among them.
 * When `sourceId` is itself a linked copy, everything links to its original.
 */
export function linkTo(
  regions: Record<string, LedRegion>,
  sourceId: string,
  ids: string[]
): LedRegion[] {
  const original = regions[sourceId]?.parentId ?? sourceId;
  const out = new Map<string, LedRegion>();
  for (const id of ids) {
    const r = regions[id];
    if (!r || id === original) continue;
    out.set(id, { ...r, parentId: original });
    for (const child of childrenOf(Object.values(regions), id))
      out.set(child.id, { ...child, parentId: original });
  }
  return [...out.values()];
}
