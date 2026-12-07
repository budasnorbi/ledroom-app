import { z } from "zod";

// Remix Digest: finds downloadable SoundCloud remixes/bootlegs of songs worth playing
// Shared by the backend and the page.

/** SoundCloud requests per day can never exceed this, whatever the settings say. */
export const HARD_DAILY_CAP = 500;

/** Search and filter tuning: code constants, not shown on the Settings page. */
export const TUNING = {
  remixKeywords: [
    "remix",
    "bootleg",
    "mashup",
    "mash-up",
    "mash up",
    "edit",
    "flip",
    "vip",
    "rework",
    "refix",
    "blend",
    "mix"
  ],
  /** Phrases removed from the title before keyword matching (they are not remixes). */
  notRemixPhrases: ["original mix", "extended mix", "radio edit", "radio mix", "album version"],
  blocklist: ["nightcore", "sped up", "speed up", "slowed", "reverb", "type beat", "8d"],
  /** Hosts that count as a download link when found in the description. */
  downloadHosts: [
    "hypeddit.com",
    "toneden.io",
    "gate.fm",
    "fanlink.to",
    "bfan.link",
    "dropbox.com",
    "drive.google.com",
    "mega.nz",
    "mediafire.com",
    "we.tl",
    "wetransfer.com",
    "bandcamp.com",
    "beatport.com",
    "hive.co"
  ],
  /** Buy buttons pointing here do not count as downloadable. */
  nonDownloadHosts: [
    "spotify.com",
    "music.apple.com",
    "youtube.com",
    "youtu.be",
    "instagram.com",
    "tiktok.com",
    "linktr.ee",
    "facebook.com",
    "twitter.com",
    "x.com"
  ],
  minDurationSec: 120,
  maxDurationSec: 600,
  /** Uploads younger than this are kept under minPlays; older ones must have reached it. */
  graceDays: 30,
  /** Songs per feed page. */
  feedSize: 15,
  /** Once this many versions of a song are liked, its other versions leave the feed. */
  hideSongAfterLikes: 2,
  appleCountries: ["us", "gb"],
  lastfmTags: ["dance", "electronic", "house", "edm"],
  historicSize: 1000,
  /** Multiplier step per net like: taste multiplier = clamp(1 + step * sum(weights), 0.2, 3). */
  weightStep: 0.25
};

/** What the Settings page edits. */
export const settingsSchema = z.object({
  genreQueries: z
    .array(z.string().trim().min(1))
    .default([
      "afro house bootleg",
      "tech house remix",
      "bass house bootleg",
      "drum and bass remix",
      "house mashup",
      "melodic techno edit"
    ]),
  minPlays: z.number().int().min(0).default(35_000),
  dailyBudget: z.number().int().min(1).max(HARD_DAILY_CAP).default(200),
  /** Searches per run for each seed bucket. */
  quotas: z
    .object({
      chart: z.number().int().min(0).default(6),
      liked: z.number().int().min(0).default(4),
      historic: z.number().int().min(0).default(20),
      genre: z.number().int().min(0).default(2)
    })
    // zod 4: prefault parses `{}` so the field defaults apply (default would return `{}` as-is)
    .prefault({})
});

export type Settings = z.infer<typeof settingsSchema>;
export const defaultSettings: Settings = settingsSchema.parse({});

/** Settings plus tuning: what the search, filters and ranking read. */
export type DigestConfig = Settings & typeof TUNING;
export const defaultConfig: DigestConfig = { ...TUNING, ...defaultSettings };

export const feedInputSchema = z.object({
  /** Songs to return; the page asks for more with "Show more". */
  limit: z.number().int().min(1).max(10000).optional(),
  q: z.string().max(200).optional(),
  /** Normalized genre ("" = no genre); omitted = all genres. */
  genre: z.string().max(100).optional(),
  /** Song order, and the order of versions inside a song. */
  order: z.enum(["best", "newest"]).default("best"),
  versions: z.enum(["plays", "best", "newest"]).default("plays"),
  keys: z
    .array(z.string().regex(/^(1[0-2]|[1-9])[AB]$/i))
    .max(24)
    .optional()
});
export type FeedInput = z.input<typeof feedInputSchema>;

export const ratingSchema = z.enum(["like", "skip", "new"]);
export type Rating = z.infer<typeof ratingSchema>;
export const rateBodySchema = z.object({ rating: ratingSchema });

export const removeSongSchema = z.object({
  key: z.string().min(1).max(500),
  label: z.string().min(1).max(500),
  trackIds: z.array(z.string().min(1).max(40)).max(2000)
});
export type RemoveSongBody = z.infer<typeof removeSongSchema>;

export interface RateResponse {
  /** Set after a like that gave the song enough liked versions: its remaining versions leave the feed. */
  hiddenTrackIds: string[];
}

export const addSeedSchema = z.union([
  z.object({ artist: z.string().trim().min(1), title: z.string().trim().min(1) }),
  z.object({ query: z.string().trim().min(2) })
]);
export type AddSeedBody = z.infer<typeof addSeedSchema>;

export type TrackState = "new" | "liked" | "skipped" | "gone" | "removed";

export interface FeedItem {
  id: string;
  title: string;
  uploader: string;
  permalinkUrl: string;
  artworkUrl: string | null;
  genre: string | null;
  /** Camelot key: from the title when it names one, else the original song's key; null when unknown. */
  camelot: { key: string; fromTitle: boolean } | null;
  type: string;
  remixer: string | null;
  seed: { id: number; artist: string | null; title: string | null; query: string } | null;
  plays: number;
  likes: number;
  reposts: number;
  playsPerDay: number;
  uploadedAt: string;
  ageDays: number;
  downloadUrl: string;
  downloadSource: string;
  score: number;
  tasteMultiplier: number;
  reasons: string[];
  state: TrackState;
  ratedAt: string | null;
}

/** best = taste-weighted score, newest = newest upload. Used for the song order and, separately, the version order inside a song. */
export type FeedSort = "best" | "newest";
/** Version order inside a song: FeedSort, or most plays first. */
export type VersionSort = FeedSort | "plays";

export interface FeedGroup {
  key: string;
  label: string;
  items: FeedItem[];
}

export interface FeedResponse {
  /** Songs, best version first (or as `order` says), at most `limit`. */
  groups: FeedGroup[];
  /** Number of song groups (not tracks) before the limit. */
  total: number;
  /** Unrated tracks in all groups. */
  tracks: number;
  /** Genres of the tracks matching the search (before the genre filter), most tracks first. */
  genres: GenreCount[];
  feedSize: number;
}

export interface GenreCount {
  /** Normalized genre, used as the filter value; "" means no genre. */
  key: string;
  label: string;
  count: number;
}

export interface HistoricStatus {
  running: boolean;
  phase: string;
  done: number;
  total: number;
  error: string | null;
  builtAt: string | null;
}

export interface StatusDto {
  budget: { used: number; limit: number; date: string };
  running: boolean;
  backoffUntil: string | null;
  failing: { count: number; error: string | null; at: string } | null;
  /** Last finished run, for the feed header. */
  lastRun: { status: string; finishedAt: string; tracksAdded: number } | null;
  counts: { seeds: number; tracks: number; unrated: number; visible: number };
  historic: HistoricStatus;
  lastfmEnabled: boolean;
  clientIdSource: "env" | "cached" | "none";
  chartsRefreshedAt: string | null;
}

export interface SeedDto {
  id: number;
  kind: "song" | "genre";
  artist: string | null;
  title: string | null;
  query: string;
  source: string;
  priority: number;
  listeners: number | null;
  active: boolean;
  lastSearchedAt: string | null;
  nextSearchAt: string;
  emptyStreak: number;
  hitCount: number;
  likes: number;
  skips: number;
}

export interface WeightDto {
  kind: string;
  key: string;
  label: string;
  weight: number;
}

export const playlistUrlSchema = z.object({ url: z.string().trim().min(1).max(500) });
export type PlaylistUrlBody = z.infer<typeof playlistUrlSchema>;

export const playlistTrackSchema = z.object({
  artist: z.string().trim().min(1).max(300),
  title: z.string().trim().min(1).max(300)
});

export const playlistMatchSchema = z.object({
  tracks: z.array(playlistTrackSchema).min(1).max(2000),
  offset: z.number().int().min(0).default(0),
  /** SoundCloud searches per call; each one spends 1 of the daily SoundCloud requests. */
  limit: z.number().int().min(1).max(10).default(5)
});
export type PlaylistMatchBody = z.infer<typeof playlistMatchSchema>;

export interface PlaylistDto {
  id: string;
  title: string;
  tracks: { artist: string; title: string }[];
}

export interface PlaylistMatchDto {
  trackIndex: number;
  /** SoundCloud versions of the song above the play minimum, closest first; empty when none. */
  items: FeedItem[];
}

export interface PlaylistMatchResponseDto {
  matches: PlaylistMatchDto[];
  /** Index of the first track not yet processed; pass back as `offset` to continue. */
  nextOffset: number;
  done: boolean;
  /** True when the daily SoundCloud request cap stopped the run early. */
  budgetExhausted: boolean;
  /** Transient SoundCloud error (429/network) that stopped the run; the failed track is retried on Continue. */
  error: string | null;
}

/** Following tab: new tracks from the people the user follows on SoundCloud. */
export interface FollowingResponseDto {
  /** False when SC_OAUTH_TOKEN is not set in .env: nothing was fetched. */
  enabled: boolean;
  /** Song groups, newest post first; versions most played first. */
  groups: FeedGroup[];
  /** Tracks read from the stream, before any filter. */
  scanned: number;
  /** Tracks dropped because the user liked or reposted them (or uploaded them). */
  hiddenOwn: number;
  /** Days of stream read back from now. */
  days: number;
  /** Oldest post read (ISO); later than `days` ago when the page limit stopped the read first. */
  oldestPost: string | null;
  /** True when the daily SoundCloud request cap cut the stream short. */
  budgetExhausted: boolean;
  /** Parts that could not be read (for example the repost list); the rest still shows. */
  warnings: string[];
}
