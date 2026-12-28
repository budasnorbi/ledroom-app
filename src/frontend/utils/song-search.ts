/** What a song is found by. `Artist` may be missing on a song remembered by an older version. */
interface Searchable {
  ID?: string;
  Title: string | null;
  Artist?: string | null;
}

/**
 * Whether a song matches a search: every word of `query` is in its title or its
 * artist (any case, any order), so "daft around" finds "Around the World" by
 * Daft Punk. A word may also be the song's whole rekordbox ID (part of one would
 * find a "2024" in many). An empty query matches every song.
 */
export function songMatches(song: Searchable, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = `${song.Title ?? ""} ${song.Artist ?? ""}`.toLowerCase();
  return words.every((word) => text.includes(word) || word === song.ID);
}
