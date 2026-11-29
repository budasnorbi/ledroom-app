/**
 * The set with `id` added where the set builder adds: right after the picked
 * track (`anchorId`) when it is in the set, else at the end.
 */
export function insertTrack(ids: string[], anchorId: string | null, id: string): string[] {
  const at = anchorId ? ids.indexOf(anchorId) : -1;
  if (at < 0) return [...ids, id];
  return [...ids.slice(0, at + 1), id, ...ids.slice(at + 1)];
}
