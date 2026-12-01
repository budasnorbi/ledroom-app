import { keyRelation, parseKey } from "../set-builder/camelot";
import type { LibraryTrack } from "../set-builder/set-builder.schemas";
import type { CatalogPage } from "song-request";
import { bestMatch, simplify, songFromVideo, type SpotifyTrack } from "./spotify-match";

/** Share of each part in how well a track follows the one playing (sums to 1). */
const WEIGHT = { key: 0.45, bpm: 0.4, genre: 0.15 };
/** Score of a part that can't be judged (a key or BPM unknown): neither good nor bad. */
const UNKNOWN = 0.3;

/** How well the tempos fit, 0 … 1; half and double time count (87 ↔ 174). */
export function bpmScore(now: number | null, bpm: number | null): number {
  if (!now || !bpm) return UNKNOWN;
  const off = Math.min(...[1, 2, 0.5].map((m) => Math.abs((bpm * m) / now - 1)));
  if (off <= 0.03) return 1;
  if (off <= 0.06) return 0.7;
  if (off <= 0.1) return 0.3;
  return 0;
}

/** How well the keys mix, 0 (clash) … 1 (same key). */
export function keyScore(now: string | null, key: string | null): number {
  const from = parseKey(now);
  const to = parseKey(key);
  return from && to ? keyRelation(from, to).score : UNKNOWN;
}

const sameGenre = (a: string | null, b: string | null): boolean =>
  !!a && !!b && normalize(a).trim() === normalize(b).trim();

/** How well a track would follow the one playing, 0 … 1: key, tempo and genre. */
export function followScore(now: LibraryTrack, t: LibraryTrack): number {
  return (
    WEIGHT.key * keyScore(now.camelot ?? now.key, t.camelot ?? t.key) +
    WEIGHT.bpm * bpmScore(now.bpm, t.bpm) +
    WEIGHT.genre * (sameGenre(now.genre, t.genre) ? 1 : 0)
  );
}

/** Lower case without accents, so "beyonce" finds "Beyoncé". */
export const normalize = (s: string): string =>
  s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

const haystacks = new WeakMap<LibraryTrack, string>();
function haystack(t: LibraryTrack): string {
  let h = haystacks.get(t);
  if (h === undefined) haystacks.set(t, (h = normalize(`${t.artist ?? ""} ${t.title}`)));
  return h;
}

/**
 * How well a track matches the search words: 3 = the title or artist is
 * exactly the search ("love" → "Love"), 2 = starts with it, 1 = contains the
 * words somewhere. 0 without a search.
 */
export function textRank(t: LibraryTrack, words: readonly string[]): number {
  if (!words.length) return 0;
  const q = words.join(" ");
  const title = normalize(t.title).trim();
  const artist = normalize(t.artist ?? "").trim();
  if (title === q || artist === q || `${artist} ${title}` === q || `${title} ${artist}` === q) {
    return 3;
  }
  if (title.startsWith(q) || artist.startsWith(q)) return 2;
  return 1;
}

/**
 * The library track a pasted link is, or null: the same strict test as the
 * Spotify search (title words, an artist, length within 15 % when both are
 * known). YouTube / SoundCloud titles are split into artist and title first.
 */
export function matchLibrary(
  library: readonly LibraryTrack[],
  song: { source: string; title: string; artists: string[]; durationSec: number | null }
): string | null {
  const wanted =
    song.source === "youtube" || song.source === "soundcloud"
      ? { ...songFromVideo(song.title, song.artists[0] ?? null), durationSec: song.durationSec }
      : { title: song.title, artists: song.artists, durationSec: song.durationSec };
  const first = simplify(wanted.title).split(" ")[0];
  if (!first) return null;
  const candidates: SpotifyTrack[] = [];
  for (const t of library) {
    if (!t.title || !simplify(t.title).includes(first)) continue;
    candidates.push({
      uri: t.id,
      name: t.title,
      artists: (t.artist ?? "")
        .split(/\s*(?:,|&|\bfeat\.?|\bft\.?|\bx\b)\s*/i)
        .filter(Boolean)
        .map((name) => ({ name })),
      // an unknown length can't be checked: count it as matching
      duration_ms: (t.lengthS ?? wanted.durationSec ?? 0) * 1000
    });
  }
  return bestMatch(candidates, wanted)?.uri ?? null;
}

/**
 * One page of the library as guests see it: tracks matching every word of the
 * search, the ones that would follow the track playing best first (by artist
 * when nothing plays). `exclude` leaves out the deck tracks and the ones played
 * tonight. Guests get the song only: no key, BPM or file path.
 */
export function searchCatalog(
  library: readonly LibraryTrack[],
  opts: {
    q: string;
    now: LibraryTrack | null;
    exclude?: ReadonlySet<string>;
    offset: number;
    limit: number;
  }
): CatalogPage {
  const words = normalize(opts.q).split(/\s+/).filter(Boolean);
  const now = opts.now;
  const hits: { t: LibraryTrack; text: number; score: number }[] = [];
  for (const t of library) {
    if (!t.title || opts.exclude?.has(t.id)) continue;
    if (words.length) {
      const h = haystack(t);
      if (!words.every((w) => h.includes(w))) continue;
    }
    hits.push({ t, text: textRank(t, words), score: now ? followScore(now, t) : 0 });
  }
  // a search: how well the words match first, then what fits the mix
  hits.sort(
    (a, b) =>
      b.text - a.text ||
      b.score - a.score ||
      (a.t.artist ?? "").localeCompare(b.t.artist ?? "") ||
      a.t.title.localeCompare(b.t.title)
  );
  return {
    ranked: !!now,
    total: hits.length,
    tracks: hits
      .slice(opts.offset, opts.offset + opts.limit)
      .map(({ t }) => ({ id: t.id, title: t.title, artist: t.artist }))
  };
}
