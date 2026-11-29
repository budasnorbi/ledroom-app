import { parseKey } from "@backend/nest/features/set-builder/camelot";
import type { LibraryTrack } from "@backend/nest/features/set-builder/set-builder.schemas";

/** "default": the list's own order (library order, or best match for recommendations). */
export type SortBy = "default" | "bpm" | "energy" | "key";

/** Whether a stored value is a sort this version knows (an old "title" one isn't). */
export const isTrackSort = (v: unknown): v is TrackSort =>
  !!v &&
  typeof v === "object" &&
  ["default", "bpm", "energy", "key"].includes((v as TrackSort).by) &&
  typeof (v as TrackSort).desc === "boolean";

export interface TrackSort {
  by: SortBy;
  desc: boolean;
}

/** Position of a key around the Camelot wheel: 1A, 1B, 2A, 2B … 12B. */
export const camelotRank = (camelot: string | null): number | null => {
  const key = parseKey(camelot);
  return key ? key.num * 2 + (key.letter === "B" ? 1 : 0) : null;
};

const valueOf = (t: LibraryTrack, by: SortBy): number | null => {
  switch (by) {
    case "bpm":
      return t.bpm;
    case "energy":
      return t.energy;
    case "key":
      return camelotRank(t.camelot ?? t.key);
    default:
      return null;
  }
};

/**
 * The items sorted by a track value. Tracks without that value (no BPM, no MIK
 * energy, unknown key) go last either way; ties keep title order, then the
 * list's own order. A new array; `get` reaches the track inside an item.
 */
export function sortTracks<T>(items: T[], get: (item: T) => LibraryTrack, sort: TrackSort): T[] {
  if (sort.by === "default") return sort.desc ? [...items].reverse() : [...items];
  const dir = sort.desc ? -1 : 1;
  return items
    .map((item, index) => ({ item, index, track: get(item), v: valueOf(get(item), sort.by) }))
    .sort((a, b) => {
      if (a.v === null || b.v === null) {
        if (a.v !== b.v) return a.v === null ? 1 : -1;
      } else if (a.v !== b.v) {
        return dir * (a.v - b.v);
      }
      const byTitle = (a.track.title ?? "").localeCompare(b.track.title ?? "");
      if (byTitle) return byTitle;
      return a.index - b.index;
    })
    .map((x) => x.item);
}

/**
 * The sort after clicking a column: a new column sorts ascending, a second click
 * descending, a third goes back to the list's own order.
 */
export const nextSort = (current: TrackSort, by: SortBy): TrackSort => {
  if (by === "default" || current.by !== by) return { by, desc: false };
  return current.desc ? { by: "default", desc: false } : { by, desc: true };
};
