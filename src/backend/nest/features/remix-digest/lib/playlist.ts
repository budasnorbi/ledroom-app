import { similarity } from "./grouping";
import type { DigestConfig, FeedItem } from "../digest.schemas";
import { DAY_MS, detectType, parseRemixer, type RawTrack } from "./candidate";
import { parseTrackKey } from "./title-key";
import { detectDownload } from "./download";
import { cleanTitle, normalize, primaryArtist } from "./text";

export interface PlaylistTrack {
  artist: string;
  title: string;
}

export interface ParsedPlaylist {
  title: string;
  tracks: PlaylistTrack[];
}

/**
 * Extract the 1001tracklists tracklist id from a full URL
 * (".../tracklist/<id>/<slug>.html"), a bare "/tracklist/<id>.html" path,
 * or a raw id. Returns null when the input is not a tracklist link.
 */
export function parseTracklistId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const url = trimmed.match(/^https?:\/\/[^/]+\/tracklist\/([a-z0-9]+)/i);
  if (url) return url[1];
  const path = trimmed.match(/^\/?tracklist\/([a-z0-9]+)/i);
  if (path) return path[1];
  return /^[a-z0-9]{4,20}$/i.test(trimmed) ? trimmed : null;
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  "#39": "'",
  apos: "'"
};

export function decodeEntities(value: string): string {
  return value.replace(
    /&(#\d+|[a-z0-9]+);/gi,
    (all, name: string) => ENTITIES[name.toLowerCase()] ?? all
  );
}

/**
 * Parse a 1001tracklists tracklist page.
 * Every real track is a schema.org MusicRecording block whose "name" meta
 * ("Artist ft. X - Title (Tag)") is directly followed by its "byArtist" meta.
 * Unidentified rows render as "ID - ID" without markup and are skipped.
 */
export function parseTracklist(html: string): ParsedPlaylist {
  const titleMeta = html.match(/<meta itemprop="name" content="([^"]*)"/);
  const tracks: PlaylistTrack[] = [];
  const re =
    /<meta itemprop="name" content="([^"]*)"\s*><meta itemprop="byArtist" content="([^"]*)"/g;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const name = decodeEntities(m[1]).trim();
    const artist = decodeEntities(m[2]).trim();
    if (!name || !artist) continue;
    const dash = name.indexOf(" - ");
    const title = dash === -1 ? name : name.slice(dash + 3).trim();
    tracks.push({ artist, title: title || name });
  }
  return { title: titleMeta ? decodeEntities(titleMeta[1]).trim() : "Tracklist", tracks };
}

export interface TrackMatch {
  track: RawTrack;
  /** Closeness to the tracklist song, 0..1. */
  score: number;
}

/**
 * Every result close to the tracklist song (title similarity plus an artist-mention bonus) that
 * passes the feed's play minimum, closest first.
 */
export function closeMatches(
  track: PlaylistTrack,
  results: RawTrack[],
  minPlays: number,
  threshold = 0.5
): TrackMatch[] {
  const wantTitle = normalize(cleanTitle(track.title));
  const wantArtist = normalize(primaryArtist(track.artist));
  const out: (TrackMatch & { raw: number })[] = [];
  for (const r of results) {
    if (r.plays <= minPlays) continue; // same rule as the feed: plays > minPlays
    const haveTitle = normalize(cleanTitle(r.title));
    if (!haveTitle) continue;
    let score = similarity(haveTitle, wantTitle);
    const text = ` ${normalize(`${r.title} ${r.uploader}`)} `;
    if (wantArtist && text.includes(` ${wantArtist} `)) score += 0.15;
    if (score >= threshold)
      out.push({ track: r, raw: score, score: Math.min(1, Math.round(score * 100) / 100) });
  }
  // Sort on the uncapped score so the artist bonus still breaks ties between exact titles.
  return out
    .sort((a, b) => b.raw - a.raw || b.track.plays - a.track.plays)
    .map(({ track, score }) => ({ track, score }));
}

/** A search result shaped like a feed card. Not stored, so it has no taste data or rating. */
export function toFeedItem(m: TrackMatch, s: DigestConfig, now: Date): FeedItem {
  const t = m.track;
  const age = Math.max(0, (now.getTime() - t.uploadedAt.getTime()) / DAY_MS);
  const download = detectDownload(t, s);
  return {
    id: t.id,
    title: t.title,
    uploader: t.uploader,
    permalinkUrl: t.permalinkUrl,
    artworkUrl: t.artworkUrl,
    genre: t.genre,
    camelot: ((k) => (k ? { key: k, fromTitle: true } : null))(parseTrackKey(t)?.camelot),
    type: detectType(t.title, s.remixKeywords, s.notRemixPhrases) ?? "original",
    remixer: parseRemixer(t.title),
    seed: null,
    plays: t.plays,
    likes: t.likes,
    reposts: t.reposts,
    playsPerDay: Math.round(t.plays / Math.max(1, age)),
    uploadedAt: t.uploadedAt.toISOString(),
    ageDays: Math.floor(age),
    downloadUrl: download?.url ?? "",
    downloadSource: download?.source ?? "",
    score: m.score,
    tasteMultiplier: 1,
    reasons: [],
    state: "new",
    ratedAt: null
  };
}
