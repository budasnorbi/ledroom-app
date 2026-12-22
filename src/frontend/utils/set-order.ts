/**
 * The set with `id` added where the set builder adds: right after the picked
 * track (`anchorId`) when it is in the set, else at the end.
 */
export function insertTrack(ids: string[], anchorId: string | null, id: string): string[] {
  const at = anchorId ? ids.indexOf(anchorId) : -1;
  if (at < 0) return [...ids, id];
  return [...ids.slice(0, at + 1), id, ...ids.slice(at + 1)];
}

/**
 * The set's rows as displayed: each id the library still knows, with the
 * position it holds in `ids` (a row's remove / move must use that, since
 * unknown ids are skipped and would shift the visible indices).
 */
export function visibleRows<T>(
  ids: string[],
  byId: Map<string, T>
): { rows: T[]; positions: number[] } {
  const rows: T[] = [];
  const positions: number[] = [];
  ids.forEach((id, i) => {
    const row = byId.get(id);
    if (row !== undefined) {
      rows.push(row);
      positions.push(i);
    }
  });
  return { rows, positions };
}

/**
 * Ids of every library track already in the set: the set's own, plus copies
 * of them (same title and artist, another file in rekordbox).
 */
export function takenIds<T extends { id: string; title: string; artist?: string | null }>(
  ids: string[],
  library: T[]
): Set<string> {
  const song = (t: T) => `${t.title}\n${t.artist ?? ""}`.toLowerCase();
  const inSet = new Set(ids);
  // untitled tracks are not copies of each other
  const songs = new Set(library.filter((t) => inSet.has(t.id) && t.title.trim()).map(song));
  const taken = new Set(ids);
  for (const t of library) if (t.title.trim() && songs.has(song(t))) taken.add(t.id);
  return taken;
}
