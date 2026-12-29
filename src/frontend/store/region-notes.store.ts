import { useMemo } from "react";
import { create } from "zustand";

/** Region id → what the DJ wrote about it. */
type Notes = Record<string, string>;

// the name it had when a review of the whole show kept more here: its notes are still there
const keyOf = (songId: string) => `ledroom.review.${songId}`;

const stored = (songId: string): { notes?: Notes } => {
  try {
    return JSON.parse(localStorage.getItem(keyOf(songId)) ?? "{}");
  } catch {
    return {};
  }
};

/** Song id → its notes, as far as they were changed since the start. */
const useNotes = create<Record<string, Notes>>(() => ({}));

export function changeNote(songId: string, regionId: string, note: string): void {
  const all = stored(songId);
  const notes = { ...(useNotes.getState()[songId] ?? all.notes), [regionId]: note };
  useNotes.setState({ [songId]: notes });
  localStorage.setItem(keyOf(songId), JSON.stringify({ ...all, notes }));
}

/** The DJ's notes on a song's parts, by the id of a part's first region. */
export function useRegionNotes(songId: string): Notes {
  const changed = useNotes((s) => s[songId]);
  const saved = useMemo(() => stored(songId).notes ?? {}, [songId]);
  return changed ?? saved;
}
