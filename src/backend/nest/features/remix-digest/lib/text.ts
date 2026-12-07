/** Lowercase, strip accents and punctuation, collapse whitespace. */
export function normalize(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

const FEAT_RE = /\s*[([]?\s*\b(featuring|feat\.?|ft\.?)\s+.*$/i;
const COLLAB_RE = /\s+(with|x|vs\.?)\s+.*$/i;

/** "Drake Featuring Future" -> "Drake", "A With B" -> "A". */
export function cleanArtist(artist: string): string {
  return artist.replace(FEAT_RE, "").replace(COLLAB_RE, "").replace(/\s+/g, " ").trim();
}

/** Drop bracketed parts and featuring credits from a title. */
export function cleanTitle(title: string): string {
  return title
    .replace(/[([][^)\]]*[)\]]/g, " ")
    .replace(FEAT_RE, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function songSeedKey(artist: string, title: string): string {
  return `song:${normalize(cleanArtist(artist))}|${normalize(cleanTitle(title))}`;
}

export function genreSeedKey(query: string): string {
  return `genre:${normalize(query)}`;
}

/** First credited artist: "Justice, Tame Impala & SZA" -> "Justice". */
export function primaryArtist(artist: string): string {
  return cleanArtist(artist)
    .split(/\s*,\s*|\s+&\s+|\s+and\s+/i)[0]
    .trim();
}

/** Search query: first artist + clean title (long multi-artist credits make SoundCloud search worse). */
export function songSeedQuery(artist: string, title: string): string {
  return `${primaryArtist(artist)} ${cleanTitle(title)}`.replace(/\s+/g, " ").trim();
}

/**
 * Guess the original song from a remix title like "Artist - Song (X Remix)".
 * Returns null when the title has no "artist - title" shape.
 */
export function parseOriginal(title: string): { artist: string; title: string } | null {
  const parts = title.split(/\s+[-–—]\s+/);
  if (parts.length !== 2) return null;
  const artist = cleanArtist(parts[0]);
  const song = cleanTitle(parts[1]);
  if (!artist || !song) return null;
  return { artist, title: song };
}

export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Whole-phrase, case-insensitive matcher; spaces and hyphens in the phrase match either. */
export function phraseRegex(phrase: string, flags = "i"): RegExp {
  const body = phrase
    .trim()
    .split(/[\s-]+/)
    .map(escapeRegex)
    .join("[\\s-]*");
  return new RegExp(`(^|[^a-z0-9])${body}(?=[^a-z0-9]|$)`, flags);
}
