import type { Region as LedRegion, Rgb } from "@backend/nest/features/led/led.types";
import {
  applyLook,
  lookForKind,
  type LookTarget,
  type SavedLook
} from "@backend/nest/features/led/look-library";
import type { SongGrid } from "@backend/nest/features/led/region-links";
import { showColors } from "./recolor";

/**
 * The effect bank in the editor (look-library.ts): which regions a look goes on,
 * which colors it takes there, and dressing a whole draft from the bank.
 */

/** A look's effect name as shown ("Fest " left out, as in the effect picker). */
export const shortEffect = (name: string) => name.replace(/^Fest /, "");

/**
 * The colors a look takes in a song: the show's own two colors when it has two
 * (a show colored by the AI or recolored by hand), else the song's colors
 * (`songColors`: picked by the user, the cover's, or the rules').
 */
export function bankPalette(
  regions: LedRegion[],
  songColors: [Rgb, Rgb] | null
): [Rgb, Rgb] | null {
  const show = showColors(regions);
  const distinct = show && show[0].join() !== show[1].join();
  return distinct ? show : (songColors ?? show);
}

/**
 * The regions a look is put on: the selected ones. A linked copy stands for its
 * original (its look is the original's, so the look goes there and every copy
 * follows); each region once.
 */
export function lookTargets(
  regions: Readonly<Record<string, LedRegion>>,
  selectedIds: readonly string[]
): LedRegion[] {
  const ids = new Set<string>();
  for (const id of selectedIds) {
    const region = regions[id];
    if (region) ids.add(region.parentId ?? region.id);
  }
  return [...ids].map((id) => regions[id]).filter((r): r is LedRegion => !!r);
}

export interface BankTarget {
  /** Effect list per device id (missing: that strip's list isn't known). */
  effects: ReadonlyMap<string, readonly string[]>;
  palette: [Rgb, Rgb] | null;
  grid: SongGrid;
}

const targetOf = (region: LedRegion, target: BankTarget): LookTarget | null => {
  const effects = target.effects.get(region.deviceId);
  return effects ? { effects, palette: target.palette, grid: target.grid } : null;
};

/**
 * `look` on `regions`: the regions that change, and how many could not take it
 * (their strip doesn't have the look's effect).
 */
export function applyLookTo(
  look: SavedLook,
  regions: LedRegion[],
  target: BankTarget
): { changed: LedRegion[]; missing: number } {
  const changed: LedRegion[] = [];
  let missing = 0;
  for (const region of regions) {
    const to = targetOf(region, target);
    const next = to && applyLook(look, region, to);
    if (next) changed.push(next);
    else missing++;
  }
  return { changed, missing };
}

/**
 * A draft dressed from the bank: every region gets a look saved for the music
 * under it (`kindOf`), the kind's looks in turn. Regions of a kind without looks
 * (or whose strip lacks the effect) stay as drafted. Returns the regions in
 * order and how many were dressed.
 */
export function dressFromBank(
  regions: LedRegion[],
  looks: readonly SavedLook[],
  kindOf: (region: LedRegion) => SavedLook["kind"],
  target: BankTarget
): { regions: LedRegion[]; dressed: number } {
  const seen = new Map<SavedLook["kind"], number>();
  let dressed = 0;
  const out = regions.map((region) => {
    const kind = kindOf(region);
    const index = seen.get(kind) ?? 0;
    const look = lookForKind(looks, kind, index);
    const to = targetOf(region, target);
    const next = look && to ? applyLook(look, region, to) : null;
    if (!next) return region;
    seen.set(kind, index + 1);
    dressed++;
    return next;
  });
  return { regions: out, dressed };
}

/** A name for a new look that no saved look has yet ("Strobe", "Strobe 2", …). */
export function freeLookName(looks: readonly SavedLook[], base: string): string {
  const taken = new Set(looks.map((l) => l.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`;
}
