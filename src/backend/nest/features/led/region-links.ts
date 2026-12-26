import { alignToBars, fitAutomation, fitPeriod } from "./automation";
import { bpmOver, tempoOf, type Tempo } from "./tempo";
import type { ChildRegion, ParentRegion, Region, StoredRegion } from "./led.types";

/**
 * Linked regions: a parent (the original, a region with its own look) and its
 * children (its copies: every copy is linked). A child stores only where and
 * when it plays and its parent; name, effect, spread and curves are the
 * parent's, fitted to the child: a period fitted to the region to the child's
 * length, cycles lined up with the bars where it starts, curves cut or extended
 * to its length. So the children can never drift from the parent. Shared by the
 * backend (playback, DJ mode) and the renderer (its store holds resolved regions).
 */

/** A song's beat grid, as the region fitting needs it (song ms, encoder delay removed). */
export interface SongGrid {
  /** At the first beat. */
  bpm: number | null;
  tempo?: Tempo;
  beatTimesMs: number[];
  /** First downbeat. */
  firstBarMs?: number;
}

/** No grid known: periods and phases are taken from the parent as they are. */
export const NO_GRID: SongGrid = { bpm: null, beatTimesMs: [] };

/** The grid of a rekordbox beat grid (beat times minus the encoder delay, like the waveform's). */
export function songGrid(grid: {
  bpm: number;
  startOffsetMs?: number;
  beats: { offsetMs: number; beatWithinBar: number; bpm?: number }[];
  encoderDelayMs: number;
}): SongGrid & { tempo: Tempo } {
  const beatTimesMs = grid.beats.map((b) => b.offsetMs - grid.encoderDelayMs);
  const firstBar = grid.beats.find((b) => b.beatWithinBar === 1);
  return {
    bpm: grid.bpm || null,
    tempo: tempoOf(grid),
    beatTimesMs,
    firstBarMs: firstBar ? firstBar.offsetMs - grid.encoderDelayMs : undefined
  };
}

/** A linked child (stored, input or resolved region). */
export const isChild = <T extends object>(region: T): region is Extract<T, { parentId: string }> =>
  typeof (region as { parentId?: unknown }).parentId === "string";

/** The parent a copy of `region` links to: its own parent, or itself (a copy of a copy links to the original). */
export const linkTarget = (region: Region): string => region.parentId ?? region.id;

/**
 * The parent a new copy of `region` gets among `regions` (the song's regions now):
 * its link target while that is still there as an original. A copy made after
 * the original was deleted (pasted from the clipboard) is independent: linked to
 * a parent that is gone it would be stored without a look and lost on the next load.
 */
export function copyParent(
  region: Region,
  regions: Readonly<Record<string, Region>>
): string | undefined {
  const target = regions[linkTarget(region)];
  return target && !target.parentId ? target.id : undefined;
}

/** A child with its parent's look, fitted to the child's length and start. */
export function resolveChild(child: ChildRegion, parent: ParentRegion, grid: SongGrid): Region {
  const length = child.endMs - child.startMs;
  const effect = alignToBars(
    fitPeriod(parent.effect, length, bpmOver(grid, child)),
    child.startMs,
    grid.beatTimesMs,
    grid.firstBarMs
  );
  return {
    id: child.id,
    songId: child.songId,
    startMs: child.startMs,
    endMs: child.endMs,
    layer: child.layer,
    groupId: child.groupId,
    stripGroup: child.stripGroup,
    hidden: child.hidden,
    parentId: parent.id,
    label: parent.label,
    spread: parent.spread,
    effect,
    automation:
      parent.automation &&
      fitAutomation(
        parent.automation,
        { startMs: 0, endMs: parent.endMs - parent.startMs },
        { startMs: 0, endMs: length }
      )
  };
}

/**
 * Regions as readers see them: fitted to the beat grid, children resolved against their parent. A child
 * whose parent is gone (or is a child itself) has no look and is left out.
 */
export function resolveRegions(
  stored: readonly (StoredRegion | Region)[],
  grid: SongGrid
): { regions: Region[]; orphans: string[] } {
  const parents = new Map<string, ParentRegion>();
  for (const r of stored) if (!isChild(r)) parents.set(r.id, r as ParentRegion);
  const regions: Region[] = [];
  const orphans: string[] = [];
  for (const r of stored) {
    if (!isChild(r)) {
      // fitted like its copies: the grid may have been corrected since it was made
      const region = r as Region;
      const fitted = fitPeriod(region.effect, region.endMs - region.startMs, bpmOver(grid, region));
      const effect = alignToBars(fitted, region.startMs, grid.beatTimesMs, grid.firstBarMs);
      regions.push(effect === region.effect ? region : { ...region, effect });
      continue;
    }
    const parent = parents.get(r.parentId);
    if (parent) regions.push(resolveChild(r, parent, grid));
    else orphans.push(r.id);
  }
  return { regions, orphans };
}

/** The regions linked to parent `parentId`. */
export const childrenOf = (regions: Iterable<Region>, parentId: string): Region[] =>
  [...regions].filter((r) => r.parentId === parentId);

/**
 * Regions to save after parent `parentId` is deleted: its longest remaining child
 * (a shorter one has only the start of the curves), the earliest of those, takes over as the parent (with the look it shows), the others link to
 * it. `regions` = resolved regions without the deleted ones.
 */
export function promoteChildren(regions: Iterable<Region>, parentId: string): Region[] {
  // whole ms: copies of the same length on the beat grid differ by fractions
  const length = (r: Region) => Math.round(r.endMs - r.startMs);
  const children = childrenOf(regions, parentId).sort(
    (a, b) => length(b) - length(a) || a.startMs - b.startMs
  );
  if (!children.length) return [];
  const [heir, ...rest] = children;
  return [{ ...heir, parentId: undefined }, ...rest.map((r) => ({ ...r, parentId: heir.id }))];
}
