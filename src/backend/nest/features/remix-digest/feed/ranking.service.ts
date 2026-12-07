import { Injectable } from "@nestjs/common";
import type {
  DigestConfig,
  FeedGroup,
  FeedInput,
  FeedItem,
  FeedResponse,
  TrackState
} from "../digest.schemas";
import { groupBySong } from "../lib/grouping";
import { normalize } from "../lib/text";
import { ageInDays, playsPerDay, score, tasteMultiplier } from "../lib/ranking";
import { weightKeys } from "../lib/weights";
import {
  DigestDb,
  placeholders,
  toRemovedSong,
  toSeed,
  toTasteWeight,
  toTrack,
  type Seed,
  type Track
} from "../digest.db";
import { SettingsService } from "../settings/settings.service";

type TrackRow = Track & { seed: Seed | null };
type WeightMap = Map<string, { weight: number; label: string }>;

type SeedGroup = { key: string; title: string; label: string };

function seedGroupOf(seed: Seed | null): SeedGroup | null {
  return seed?.kind === "song" && seed.title
    ? { key: seed.normKey, title: seed.title, label: seedLabel(seed) ?? seed.title }
    : null;
}

/** Newest upload first; ties keep the score order. */
function newestFirst(items: FeedItem[]): FeedItem[] {
  return [...items].sort((a, b) => Date.parse(b.uploadedAt) - Date.parse(a.uploadedAt));
}

/** Most plays first; ties keep the score order. */
const mostPlayedFirst = (items: FeedItem[]) => [...items].sort((a, b) => b.plays - a.plays);

const newestUpload = (items: FeedItem[]) => Math.max(...items.map((i) => Date.parse(i.uploadedAt)));

export function seedLabel(seed: Pick<Seed, "artist" | "title" | "query"> | null): string | null {
  if (!seed) return null;
  return seed.artist && seed.title ? `${seed.artist} - ${seed.title}` : seed.query;
}

/** The feed: unrated tracks above the play minimum, grouped by song and ranked by plays/day × taste. */
@Injectable()
export class RankingService {
  constructor(
    private readonly db: DigestDb,
    private readonly settings: SettingsService
  ) {}

  /** Tracks matching `where`, with their seed. */
  private rows(where: string, params: unknown[]): TrackRow[] {
    const tracks = this.db.all(`SELECT * FROM "Track" WHERE ${where}`, ...params).map(toTrack);
    const seeds = this.seedsByIds(tracks.map((t) => t.seedId));
    return tracks.map((t) => ({
      ...t,
      seed: t.seedId != null ? (seeds.get(t.seedId) ?? null) : null
    }));
  }

  private seedsByIds(ids: (number | null)[]): Map<number, Seed> {
    const unique = [...new Set(ids.filter((id): id is number => id != null))];
    if (!unique.length) return new Map();
    const rows = this.db.all(
      `SELECT * FROM "Seed" WHERE id IN (${placeholders(unique.length)})`,
      ...unique
    );
    return new Map(rows.map(toSeed).map((x) => [x.id, x]));
  }

  private weights(): WeightMap {
    const rows = this.db.all(`SELECT * FROM "TasteWeight"`).map(toTasteWeight);
    return new Map(rows.map((w) => [`${w.kind}:${w.key}`, { weight: w.weight, label: w.label }]));
  }

  private toItem(t: TrackRow, weights: WeightMap, s: DigestConfig, now: Date): FeedItem {
    const ppd = playsPerDay(t.plays, t.uploadedAt, now);

    let sum = 0;
    const reasons: string[] = [];
    for (const k of weightKeys({ ...t, seedLabel: seedLabel(t.seed) })) {
      const w = weights.get(`${k.kind}:${k.key}`);
      if (!w || w.weight === 0) continue;
      sum += w.weight;
      reasons.push(`${k.kind} ${w.label} ${w.weight > 0 ? "+" : ""}${w.weight}`);
    }
    const mult = tasteMultiplier(sum, s.weightStep);

    return {
      id: t.id,
      title: t.title,
      uploader: t.uploader,
      permalinkUrl: t.permalinkUrl,
      artworkUrl: t.artworkUrl,
      genre: t.genre,
      camelot: t.camelotKey
        ? { key: t.camelotKey, fromTitle: true }
        : t.seed?.originalKey
          ? { key: t.seed.originalKey, fromTitle: false }
          : null,
      type: t.type,
      remixer: t.remixer,
      seed: t.seed
        ? { id: t.seed.id, artist: t.seed.artist, title: t.seed.title, query: t.seed.query }
        : null,
      plays: t.plays,
      likes: t.likes,
      reposts: t.reposts,
      playsPerDay: Math.round(ppd),
      uploadedAt: t.uploadedAt.toISOString(),
      ageDays: Math.floor(ageInDays(t.uploadedAt, now)),
      downloadUrl: t.downloadUrl,
      downloadSource: t.downloadSource,
      score: Math.round(score(ppd, mult) * 1000) / 1000,
      tasteMultiplier: Math.round(mult * 100) / 100,
      reasons,
      state: t.state as TrackState,
      ratedAt: t.ratedAt?.toISOString() ?? null
    };
  }

  feed(input: FeedInput): FeedResponse {
    const { q, genre, keys, order = "best", versions = "plays" } = input;
    const s = this.settings.config();
    const now = new Date();
    const unrated = this.withoutRemoved(this.rows(`state = 'new' AND plays > ?`, [s.minPlays]), s);
    const hidden = new Set(this.likedEnoughSongs(unrated, s).flatMap((g) => g.trackIds));
    const tracks = hidden.size ? unrated.filter((t) => !hidden.has(t.id)) : unrated;
    // Search: every word must appear in the title, uploader, remixer, genre or original song.
    const words = normalize(q ?? "")
      .split(" ")
      .filter(Boolean);
    const matching = words.length
      ? tracks.filter((t) => {
          const hay = ` ${normalize([t.title, t.uploader, t.remixer, t.genre, seedLabel(t.seed)].filter(Boolean).join(" "))} `;
          return words.every((w) => hay.includes(w));
        })
      : tracks;
    // Genre counts over the search results; SoundCloud genres are free text, so group by normalized form.
    const byGenre = new Map<string, { labels: Map<string, number>; count: number }>();
    for (const t of matching) {
      const key = normalize(t.genre ?? "");
      const label = t.genre?.trim() || "No genre";
      const g = byGenre.get(key) ?? { labels: new Map(), count: 0 };
      g.count++;
      g.labels.set(label, (g.labels.get(label) ?? 0) + 1);
      byGenre.set(key, g);
    }
    const genres = [...byGenre.entries()]
      .map(([key, g]) => ({
        key,
        label: [...g.labels.entries()].sort((a, b) => b[1] - a[1])[0][0],
        count: g.count
      }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
    const genreKey = genre === undefined ? null : normalize(genre);
    const keySet = keys?.length ? new Set(keys.map((k) => k.toUpperCase())) : null;
    const filtered = matching.filter(
      (t) =>
        (genreKey === null || normalize(t.genre ?? "") === genreKey) &&
        // Key written in the title wins; the original song's key is the fallback.
        (!keySet || keySet.has(t.camelotKey ?? t.seed?.originalKey ?? ""))
    );

    const weights = this.weights();
    const items = filtered.map((t) => ({ item: this.toItem(t, weights, s, now), t }));
    const groups: FeedGroup[] = groupBySong(
      items.map(({ item, t }) => ({ ...item, seed: seedGroupOf(t.seed), item })),
      s.remixKeywords
    ).map((g) => ({ key: g.key, label: g.label, items: g.items.map((i) => i.item) }));
    // Songs: by their best version's score (groupBySong order) or by their newest upload.
    const songs =
      order === "newest"
        ? [...groups].sort((a, b) => newestUpload(b.items) - newestUpload(a.items))
        : groups;
    const sorted =
      versions === "best"
        ? songs
        : songs.map((g) => ({
            ...g,
            items: versions === "newest" ? newestFirst(g.items) : mostPlayedFirst(g.items)
          }));
    return {
      groups: sorted.slice(0, input.limit ?? s.feedSize),
      total: sorted.length,
      tracks: items.length,
      feedSize: s.feedSize,
      genres
    };
  }

  /**
   * Songs that already have `hideSongAfterLikes` liked versions, with the unrated tracks of each
   * song among `unrated`.
   */
  private likedEnoughSongs(
    unrated: TrackRow[],
    s: DigestConfig
  ): { likeIds: string[]; trackIds: string[] }[] {
    if (s.hideSongAfterLikes <= 0 || unrated.length === 0) return [];
    const liked = this.rows(`state = 'liked'`, []);
    if (liked.length < s.hideSongAfterLikes) return [];
    const likedIds = new Set(liked.map((t) => t.id));
    const groups = groupBySong(
      [...unrated, ...liked].map((t) => ({
        id: t.id,
        title: t.title,
        score: 0,
        seed: seedGroupOf(t.seed)
      })),
      s.remixKeywords
    );
    return groups
      .map((g) => ({
        likeIds: g.items.filter((i) => likedIds.has(i.id)).map((i) => i.id),
        trackIds: g.items.filter((i) => !likedIds.has(i.id)).map((i) => i.id)
      }))
      .filter((g) => g.likeIds.length >= s.hideSongAfterLikes);
  }

  /**
   * Drops tracks of songs the user removed. Each removed song joins the grouping as an anchor, so new
   * versions found later (same seed, or the same or a near-identical song name) are dropped too.
   */
  private withoutRemoved(tracks: TrackRow[], s: DigestConfig): TrackRow[] {
    const removed = this.db.all(`SELECT * FROM "RemovedSong"`).map(toRemovedSong);
    if (removed.length === 0 || tracks.length === 0) return tracks;
    const anchors = removed.map((r) => ({
      id: `rm:${r.key}`,
      title: r.title,
      score: 0,
      seed: r.seedKey ? { key: r.seedKey, title: r.title, label: r.label } : null
    }));
    const groups = groupBySong(
      [
        ...tracks.map((t) => ({ id: t.id, title: t.title, score: 0, seed: seedGroupOf(t.seed) })),
        ...anchors
      ],
      s.remixKeywords
    );
    const drop = new Set(
      groups
        .filter((g) => g.items.some((i) => i.id.startsWith("rm:")))
        .flatMap((g) => g.items.map((i) => i.id))
    );
    return tracks.filter((t) => !drop.has(t.id));
  }

  /** After liking `trackId`: the feed tracks of its song, if the song now has enough liked versions to leave the feed. */
  hiddenAfterLike(trackId: string): string[] {
    const s = this.settings.config();
    const unrated = this.rows(`state = 'new' AND plays > ?`, [s.minPlays]);
    return (
      this.likedEnoughSongs(unrated, s).find((g) => g.likeIds.includes(trackId))?.trackIds ?? []
    );
  }
}
