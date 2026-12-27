// Link parsing and metadata for the supported sources: YouTube, SoundCloud, Spotify, Apple Music.
//
// Every song is identified by a "tag" that also ends up in the file name ("Title [tag].m4a"),
// so the download folder itself tells us what is already there:
//   YouTube      <11-char video id>         downloaded directly
//   SoundCloud   sc-<10 hex of user/track>  downloaded directly (yt-dlp supports SoundCloud)
//   Spotify      sp-<22-char track id>      DRM-protected: we read title + artist + length and
//   Apple Music  am-<numeric track id>      download the best matching YouTube video instead

import crypto from "crypto";
import type { Source } from "./server";

export type LinkSource = Exclude<Source, "library">;

/** A supported song link, parsed. */
export interface ParsedSong {
  source: LinkSource;
  id: string;
  url: string;
  tag: string;
  /** Apple Music: the store country of the link. */
  country?: string;
}

/** What a lookup found; `notFound` when the song doesn't exist, {} when offline. */
export interface SongMeta {
  notFound?: boolean;
  title?: string;
  author?: string;
  thumb?: string | null;
  artists?: string[];
  durationSec?: number | null;
}

const UA = { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" };
const TIMEOUT = 5000;

// Any link we might handle, anywhere in shared text ("Check this out: https://... via Spotify").
const LINK_RE =
  /(?:https?:\/\/)?(?:[\w-]+\.)*(?:youtube\.com|youtu\.be|soundcloud\.com|spotify\.com|spotify\.link|spoti\.fi|music\.apple\.com|itunes\.apple\.com)\/[^\s"'<>]*/i;

/** Sources whose audio can't be downloaded; they are matched to a YouTube video by title + artist. */
export const SEARCH_SOURCES: ReadonlySet<Source> = new Set<Source>(["spotify", "apple"]);

const YT_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const SP_ID_RE = /^[A-Za-z0-9]{22}$/;
const SC_NAME_RE = /^[\w-]+$/;
// First path segments on soundcloud.com that are not user profiles.
const SC_RESERVED_USERS = new Set([
  "discover",
  "search",
  "stream",
  "charts",
  "upload",
  "you",
  "pages",
  "settings",
  "messages",
  "notifications",
  "stations",
  "people",
  "tags",
  "feed",
  "terms-of-use",
  "pro",
  "mobile",
  "jobs"
]);
// Second path segments that are profile tabs or playlists, not tracks.
const SC_RESERVED_TRACKS = new Set([
  "sets",
  "albums",
  "tracks",
  "likes",
  "reposts",
  "popular-tracks",
  "followers",
  "following",
  "comments",
  "spotlight",
  "toptracks",
  "playlists"
]);

function findLink(text: unknown): URL | null {
  const found = String(text || "")
    .slice(0, 2000)
    .match(LINK_RE);
  if (!found) return null;
  const link = found[0].replace(/[^\w/-]+$/, ""); // the sentence's own ")", "." or "!"
  try {
    return new URL(/^https?:\/\//i.test(link) ? link : `https://${link}`);
  } catch {
    return null;
  }
}

function hostOf(u: URL): string {
  return u.hostname.toLowerCase().replace(/^(www\.|m\.)/, "");
}

/** Parses a full URL into { source, id, url, tag } without any network access, or null. */
function parseUrl(u: URL): ParsedSong | null {
  const host = hostOf(u);

  if (host === "youtu.be" || host === "youtube.com" || host === "music.youtube.com") {
    let id: string | null | undefined;
    if (host === "youtu.be") id = u.pathname.slice(1).split("/")[0];
    else if (u.pathname === "/watch") id = u.searchParams.get("v");
    else id = u.pathname.match(/^\/(shorts|live|embed)\/([^/]+)/)?.[2];
    if (!id || !YT_ID_RE.test(id)) return null;
    return { source: "youtube", id, url: `https://youtu.be/${id}`, tag: id };
  }

  if (host === "soundcloud.com") {
    // /<user>/<track>, or /<user>/<track>/s-<secret> for private share links.
    const parts = u.pathname.split("/").filter(Boolean);
    const [user, track, secret] = parts;
    if (parts.length < 2 || parts.length > 3) return null;
    if (!SC_NAME_RE.test(user) || !SC_NAME_RE.test(track)) return null;
    if (SC_RESERVED_USERS.has(user.toLowerCase()) || SC_RESERVED_TRACKS.has(track.toLowerCase()))
      return null;
    if (secret && !/^s-[A-Za-z0-9]+$/.test(secret)) return null;
    // User and track names are case-insensitive, the private-link secret is not.
    const id = [user.toLowerCase(), track.toLowerCase(), secret].filter(Boolean).join("/");
    const hash = crypto
      .createHash("sha1")
      .update(`${user}/${track}`.toLowerCase())
      .digest("hex")
      .slice(0, 10);
    return { source: "soundcloud", id, url: `https://soundcloud.com/${id}`, tag: `sc-${hash}` };
  }

  if (host === "open.spotify.com" || host === "play.spotify.com") {
    // /track/<id>, also with a locale prefix: /intl-de/track/<id>
    const m = u.pathname.match(/^(?:\/intl-[\w-]+)?\/track\/([A-Za-z0-9]+)/);
    if (!m || !SP_ID_RE.test(m[1])) return null;
    return {
      source: "spotify",
      id: m[1],
      url: `https://open.spotify.com/track/${m[1]}`,
      tag: `sp-${m[1]}`
    };
  }

  if (host === "music.apple.com" || host === "geo.music.apple.com" || host === "itunes.apple.com") {
    // Shared songs look like /<country>/album/<name>/<albumId>?i=<trackId> or /<country>/song/<name>/<trackId>.
    const m = u.pathname.match(/^\/(?:([a-z]{2})\/)?(album|song)\/(?:[^/]+\/)?(?:id)?(\d+)\/?$/i);
    if (!m) return null;
    const country = (m[1] || "us").toLowerCase();
    const id = m[2].toLowerCase() === "song" ? m[3] : u.searchParams.get("i");
    if (!id || !/^\d{1,15}$/.test(id)) return null;
    return {
      source: "apple",
      id,
      country,
      url: `https://music.apple.com/${country}/song/${id}`,
      tag: `am-${id}`
    };
  }

  return null;
}

// Short links redirect to the real page. Only these hosts are ever fetched, and the result
// must parse as a normal link, so a guest can't make the laptop fetch arbitrary URLs.
const SHORT_HOSTS = new Set(["on.soundcloud.com", "spotify.link", "spoti.fi", "spotify.app.link"]);

async function resolveShort(u: URL): Promise<ParsedSong | null> {
  let current = u;
  for (let i = 0; i < 3; i++) {
    if (!SHORT_HOSTS.has(current.hostname.toLowerCase())) break;
    const r = await fetch(current, {
      redirect: "manual",
      headers: UA,
      signal: AbortSignal.timeout(TIMEOUT)
    });
    const loc = r.headers.get("location");
    if (loc) {
      current = new URL(loc, current);
      continue;
    }
    // Some short links answer with an HTML page that contains the target link.
    const body = (await r.text()).slice(0, 200000);
    const m = body.match(
      /https:\/\/(?:open\.spotify\.com\/(?:intl-[\w-]+\/)?track\/[A-Za-z0-9]{22}|soundcloud\.com\/[\w-]+\/[\w-]+(?:\/s-[A-Za-z0-9]+)?)/
    );
    if (!m) return null;
    current = new URL(m[0]);
  }
  return parseUrl(current);
}

/** Finds a supported song link in text. Resolves short links (network). */
export async function parseInput(text: unknown): Promise<ParsedSong | { error: string }> {
  const u = findLink(text);
  if (!u)
    return { error: "That doesn't look like a YouTube, Spotify, Apple Music or SoundCloud link." };
  const direct = parseUrl(u);
  if (direct) return direct;
  if (SHORT_HOSTS.has(u.hostname.toLowerCase())) {
    try {
      const resolved = await resolveShort(u);
      if (resolved) return resolved;
    } catch {
      /* fall through */
    }
    return { error: "Couldn't open that short link. Try copying the full link instead." };
  }
  if (/spotify/i.test(u.hostname))
    return { error: "Only Spotify song links work, not albums, playlists or artists." };
  if (/soundcloud/i.test(u.hostname))
    return { error: "Only SoundCloud track links work, not playlists or profiles." };
  if (/apple/i.test(u.hostname))
    return { error: "Only Apple Music song links work, not albums or playlists." };
  if (/youtu/i.test(u.hostname))
    return { error: "Only YouTube video links work, not playlists or channels." };
  return { error: "That doesn't look like a video link." };
}

// ---------- metadata (title, artist, thumbnail) ----------

const metaCache = new Map<string, SongMeta>();

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- third-party JSON, read defensively
async function getJson(url: string): Promise<any> {
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(TIMEOUT) });
  // Apple answers 403 to too many lookups: later it works again
  const refused = r.status === 403 && !url.startsWith("https://itunes.apple.com/");
  if (r.status === 404 || r.status === 400 || refused) return { notFound: true };
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

async function youtubeMeta(s: ParsedSong): Promise<SongMeta> {
  const meta = { thumb: `https://i.ytimg.com/vi/${s.id}/mqdefault.jpg` };
  const j = await getJson(
    `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${s.id}`)}`
  );
  if (j.notFound) return { notFound: true };
  return { ...meta, title: j.title, author: j.author_name };
}

async function soundcloudMeta(s: ParsedSong): Promise<SongMeta> {
  const j = await getJson(
    `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(s.url)}`
  );
  if (j.notFound) return { notFound: true };
  // oEmbed titles look like "Track by Artist".
  const by = ` by ${j.author_name}`;
  const title =
    j.title && j.author_name && j.title.endsWith(by) ? j.title.slice(0, -by.length) : j.title;
  return { title, author: j.author_name, thumb: j.thumbnail_url };
}

// The embed page carries the track data (name, artists, duration) as JSON. No API key needed.
async function spotifyMeta(s: ParsedSong): Promise<SongMeta> {
  const r = await fetch(`https://open.spotify.com/embed/track/${s.id}`, {
    headers: UA,
    signal: AbortSignal.timeout(TIMEOUT)
  });
  if (r.status === 404 || r.status === 400) return { notFound: true };
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const html = await r.text();
  const m = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  const e = m && JSON.parse(m[1])?.props?.pageProps?.state?.data?.entity;
  if (!e || !e.name) return { notFound: true };
  const images: { url: string; maxWidth?: number }[] = e.visualIdentity?.image || [];
  const thumb = images
    .slice()
    .sort((a, b) => Math.abs((a.maxWidth || 0) - 300) - Math.abs((b.maxWidth || 0) - 300))[0];
  const artists: string[] = (e.artists || []).map((a: { name?: string }) => a.name).filter(Boolean);
  return {
    title: e.name,
    author: artists.join(", "),
    artists,
    durationSec: e.duration ? Math.round(e.duration / 1000) : null,
    thumb: thumb?.url
  };
}

// Apple's public iTunes Lookup API (documented, no key needed).
async function appleMeta(s: ParsedSong): Promise<SongMeta> {
  const j = await getJson(
    `https://itunes.apple.com/lookup?id=${s.id}&country=${s.country || "us"}`
  );
  const t =
    !j.notFound &&
    (j.results || []).find((x: { wrapperType?: string }) => x.wrapperType === "track");
  if (!t || !t.trackName) return { notFound: true };
  return {
    title: t.trackName,
    author: t.artistName,
    artists: t.artistName ? [t.artistName] : [],
    durationSec: t.trackTimeMillis ? Math.round(t.trackTimeMillis / 1000) : null,
    thumb: t.artworkUrl100 ? t.artworkUrl100.replace(/100x100bb/, "300x300bb") : null
  };
}

const META: Record<LinkSource, (s: ParsedSong) => Promise<SongMeta>> = {
  youtube: youtubeMeta,
  soundcloud: soundcloudMeta,
  spotify: spotifyMeta,
  apple: appleMeta
};

/** { title, author, thumb, artists?, durationSec? }, { notFound: true }, or {} when offline. Successful lookups are cached. */
export async function getMeta(s: ParsedSong): Promise<SongMeta> {
  const key = `${s.source}:${s.id}`;
  const cached = metaCache.get(key);
  if (cached) return cached;
  let meta: SongMeta;
  try {
    meta = await META[s.source](s);
  } catch {
    return {}; // offline / slow: preview without title, try again next time
  }
  if (meta.title) meta.title = String(meta.title).slice(0, 200);
  if (meta.author) meta.author = String(meta.author).slice(0, 200);
  if (metaCache.size > 500) metaCache.clear();
  if (!meta.notFound) metaCache.set(key, meta); // a page without the song's data may be a hiccup
  return meta;
}

/** Versions a DJ doesn't want from a YouTube search, unless the requested title names them. */
const UNWANTED = [
  "live",
  "nightcore",
  "sped up",
  "speed up",
  "slowed",
  "reverb",
  "8d",
  "karaoke",
  "instrumental",
  "acapella",
  "cover",
  "remix",
  "bass boosted",
  "hour",
  "loop",
  "reaction",
  "tutorial",
  "piano"
];

/**
 * yt-dlp's search for a Spotify / Apple Music song (that audio is DRM-protected): its extended mix
 * first, else the radio edit (about the length the store gives). Either way the video title must
 * have the song's title words and none of the UNWANTED versions. yt-dlp takes the first video that
 * passes one of the two filters (--match-filters given twice = either).
 */
export function searchArgs(
  song: { title: string; artists?: string[]; durationSec?: number | null },
  maxDurationSec: number
): { name: string; args: string[] } {
  const artist = (song.artists || []).join(", ");
  const name = artist ? `${artist} - ${song.title}` : song.title;
  const wanted = song.title.toLowerCase();
  // "Song (feat. X) - Radio Edit" -> "song": its words in order, nothing that needs escaping
  const core = song.title.replace(/\s*[([].*?[)\]]/g, "").replace(/\s+-\s+.*$/, "");
  const words = core.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  // Whole words of the requested title and artist only ("Live" is a band too): "Recovery" must not
  // lift the ban on cover versions.
  const wantedWords = new Set(`${artist.toLowerCase()} ${wanted}`.split(/[^\p{L}\p{N}]+/u));
  const avoid = UNWANTED.filter((w) => !w.split(" ").every((part) => wantedWords.has(part))).map(
    (w) => w.replace(/ /g, "\\s*")
  );
  const common = [`title!~='(?i)\\b(${avoid.join("|")})\\b'`, `duration<${maxDurationSec}`];
  if (words.length) common.push(`title~='(?i)${words.join(".*")}'`);
  // a remix: its own words too, or the original's extended mix would pass
  const remix = song.title
    .split(/[()[\]]|\s[-–—]\s/)
    .find((part) => /\b(remix|bootleg|flip|rework|mashup)\b/i.test(part));
  for (const word of remix?.split(/[^\p{L}\p{N}]+/u) ?? [])
    if (word && !/^(extended|radio|edit|version|mix)$/i.test(word))
      common.push(`title~='(?i)${word}'`);
  const dur = song.durationSec;
  const extended = [...common, `title~='(?i)extended|original mix|club mix'`];
  const radio = [...common];
  if (dur) {
    const slack = Math.max(20, Math.round(dur * 0.15));
    extended.push(`duration>${dur}`);
    radio.push(`duration>${dur - slack}`, `duration<${dur + slack}`);
  }
  return {
    name,
    args: [
      "--match-filters",
      extended.join(" & "),
      "--match-filters",
      radio.join(" & "),
      "--max-downloads",
      "1",
      `ytsearch10:${name} extended mix`,
      `ytsearch10:${name}`
    ]
  };
}
