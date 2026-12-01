/** A Spotify track as the search returns it (the fields the match needs). */
export interface SpotifyTrack {
  uri: string;
  name: string;
  artists: { name: string }[];
  duration_ms: number;
}

/** What a request is looking for on Spotify. */
export interface WantedSong {
  title: string;
  artists: string[];
  durationSec: number | null;
}

/**
 * The night a moment belongs to, as "YYYY-MM-DD" in local time: a party that
 * runs past midnight stays on the evening it started (until noon).
 */
export function nightOf(d: Date): string {
  const n = new Date(d.getFullYear(), d.getMonth(), d.getDate() - (d.getHours() < 12 ? 1 : 0));
  const pad = (x: number) => String(x).padStart(2, "0");
  return `${n.getFullYear()}-${pad(n.getMonth() + 1)}-${pad(n.getDate())}`;
}

/** Name of tonight's request playlist: "<party / venue> <night>". */
export const playlistName = (party: string, d: Date): string =>
  `${party.trim() || "Party Requests"} ${nightOf(d)}`;

const NOISE =
  /\s*[([](?:official(?: music| lyric| audio| hd)? ?(?:video|audio|visualizer)?|lyrics?(?: video)?|audio|video|hd|hq|4k|visuali[sz]er|music video|clip officiel|videoclip|explicit|clean)[)\]]/gi;

/**
 * A YouTube / SoundCloud title and uploader as an artist and a song title:
 * "Avicii - Levels (Official Video)" → Avicii / Levels. Without " - " the
 * uploader is the artist (minus " - Topic" and "VEVO").
 */
export function songFromVideo(title: string, uploader: string | null): WantedSong {
  const clean = title.replace(NOISE, "").replace(/\s+/g, " ").trim();
  const m = /^(.+?)\s+[-–—|]\s+(.+)$/.exec(clean);
  if (m) return { artists: [m[1].trim()], title: m[2].trim(), durationSec: null };
  const who = (uploader ?? "")
    .replace(/\s*-\s*Topic$/i, "")
    .replace(/VEVO$/i, "")
    .trim();
  return { artists: who ? [who] : [], title: clean, durationSec: null };
}

/** Lower case, no accents, no brackets / feat. / punctuation: for comparing names. */
export function simplify(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s*[([].*?[)\]]/g, " ")
    .replace(/\s(?:feat\.?|ft\.?|featuring)\s.*$/, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** The Spotify search text: `track:"…" artist:"…"` (exact fields find the right song more often). */
export function searchQuery(song: WantedSong): string {
  const title = simplify(song.title) || song.title;
  const artist = song.artists[0] ? simplify(song.artists[0]) : "";
  return artist ? `track:"${title}" artist:"${artist}"` : title;
}

/** Shares of words of `a` found in `b` (0 … 1). */
function overlap(a: string, b: string): number {
  const wa = a.split(" ").filter(Boolean);
  if (!wa.length) return 0;
  const wb = new Set(b.split(" "));
  return wa.filter((w) => wb.has(w)).length / wa.length;
}

/**
 * The search result that is the requested song, or null when none is close
 * enough: the title must match (word overlap ≥ 0.8 both ways), an artist must
 * match when one is known, and the length must be within 15 % when known (no
 * live versions, extended mixes or loops).
 */
export function bestMatch(
  candidates: readonly SpotifyTrack[],
  song: WantedSong
): SpotifyTrack | null {
  const title = simplify(song.title);
  const artists = song.artists.map(simplify).filter(Boolean);
  let best: { t: SpotifyTrack; score: number } | null = null;
  for (const t of candidates) {
    const name = simplify(t.name);
    const titleScore = Math.min(overlap(title, name), overlap(name, title));
    if (titleScore < 0.8) continue;
    const names = t.artists.map((a) => simplify(a.name));
    const artistOk =
      !artists.length ||
      artists.some((a) =>
        names.some((n) => n === a || overlap(n, a) >= 0.8 || overlap(a, n) >= 0.8)
      );
    if (!artistOk) continue;
    let lengthScore = 0.5;
    if (song.durationSec) {
      const off = Math.abs(t.duration_ms / 1000 - song.durationSec) / song.durationSec;
      if (off > 0.15) continue;
      lengthScore = 1 - off;
    }
    const score = titleScore + lengthScore;
    if (!best || score > best.score) best = { t, score };
  }
  return best?.t ?? null;
}
