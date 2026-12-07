import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import type { AddSeedBody, SeedDto, Settings } from "../digest.schemas";
import { DAY_MS } from "../lib/candidate";
import { BUCKETS, nextIntervalDays, type Bucket } from "../lib/schedule";
import {
  cleanArtist,
  cleanTitle,
  genreSeedKey,
  normalize,
  songSeedKey,
  songSeedQuery
} from "../lib/text";
import { DigestDb, placeholders, toSeed, type Seed } from "../digest.db";
import { SettingsService } from "../settings/settings.service";
import { LastfmService, type SongRef } from "./lastfm.service";

export const PRIORITY = {
  liked: 300,
  manual: 300,
  chart: 200,
  similar: 150,
  genre: 50
} as const;
const CHART_REFRESH_DAYS = 7;

type Log = (msg: string) => void;

export function seedDto(s: Seed): SeedDto {
  return {
    id: s.id,
    kind: s.kind as SeedDto["kind"],
    artist: s.artist,
    title: s.title,
    query: s.query,
    source: s.source,
    priority: s.priority,
    listeners: s.listeners,
    active: s.active,
    lastSearchedAt: s.lastSearchedAt?.toISOString() ?? null,
    nextSearchAt: s.nextSearchAt.toISOString(),
    emptyStreak: s.emptyStreak,
    hitCount: s.hitCount,
    likes: s.likes,
    skips: s.skips
  };
}

@Injectable()
export class SeedsService {
  private readonly logger = new Logger("Seeds");

  constructor(
    private readonly db: DigestDb,
    private readonly settings: SettingsService,
    private readonly lastfm: LastfmService
  ) {}

  /**
   * Insert a song seed, or raise the priority of an existing one.
   * Seeds the user removed (active=false) are only revived by explicit sources (liked/manual).
   */
  async upsertSongSeed(
    artist: string,
    title: string,
    source: string,
    priority: number,
    extra: { listeners?: number | null } = {}
  ): Promise<{ seed: Seed; created: boolean } | null> {
    const key = songSeedKey(artist, title);
    const [a, t] = key.slice(5).split("|");
    if (!a || !t) return null;
    const existing = this.byKey(key);
    // Liked/manual sources revive removed seeds, except songs the user removed from the feed.
    const revive =
      (source === "liked" || source === "manual") &&
      !this.db.get(`SELECT 1 FROM "RemovedSong" WHERE seedKey = ?`, key);
    if (existing) {
      this.db.run(
        `UPDATE "Seed" SET priority = ?, listeners = coalesce(?, listeners) WHERE id = ?`,
        Math.max(existing.priority, priority),
        extra.listeners ?? null,
        existing.id
      );
      if (revive) {
        this.db.run(
          `UPDATE "Seed" SET active = 1, source = ?, nextSearchAt = ? WHERE id = ?`,
          source,
          new Date(),
          existing.id
        );
      }
      return { seed: this.byId(existing.id)!, created: false };
    }
    const seed = this.insert({
      kind: "song",
      artist: cleanArtist(artist),
      title: cleanTitle(title),
      query: songSeedQuery(artist, title),
      normKey: key,
      source,
      priority,
      listeners: extra.listeners ?? null
    });
    return { seed, created: true };
  }

  /** Add Last.fm songs similar to a liked song seed (once per seed). Returns the number of similar songs. */
  async expandSimilar(seed: Seed): Promise<number> {
    if (
      seed.similarFetched ||
      !this.lastfm.enabled ||
      seed.kind !== "song" ||
      !seed.artist ||
      !seed.title
    )
      return 0;
    const similar = await this.lastfm.similar(seed.artist, seed.title, 8);
    for (const s of similar)
      await this.upsertSongSeed(s.artist, s.title, "similar", PRIORITY.similar);
    this.db.run(`UPDATE "Seed" SET similarFetched = 1 WHERE id = ?`, seed.id);
    this.logger.log(`Added ${similar.length} similar seeds for ${seed.artist} - ${seed.title}`);
    return similar.length;
  }

  /** A seed added on the Settings page: a song, or a genre search query. */
  async add(b: AddSeedBody): Promise<Seed> {
    if ("query" in b) return this.addGenreSeed(b.query);
    const res = await this.upsertSongSeed(b.artist, b.title, "manual", PRIORITY.manual);
    if (!res) throw new NotFoundException("Artist/title empty after cleaning");
    return res.seed;
  }

  async addGenreSeed(query: string): Promise<Seed> {
    const normKey = genreSeedKey(query);
    const existing = this.byKey(normKey);
    if (existing) {
      this.db.run(`UPDATE "Seed" SET active = 1 WHERE id = ?`, existing.id);
      return this.byId(existing.id)!;
    }
    return this.insert({
      kind: "genre",
      query: query.trim(),
      normKey,
      source: "genre",
      priority: PRIORITY.genre
    });
  }

  /** Make genre seeds match settings.genreQueries. */
  async syncGenreSeeds(): Promise<void> {
    const s = this.settings.get();
    const wanted = new Set(s.genreQueries.map(genreSeedKey));
    for (const q of s.genreQueries) await this.addGenreSeed(q);
    const existing = this.db.all<{ id: number; normKey: string }>(
      `SELECT id, normKey FROM "Seed" WHERE kind = 'genre' AND active = 1`
    );
    const stale = existing.filter((g) => !wanted.has(g.normKey)).map((g) => g.id);
    if (stale.length)
      this.db.run(
        `UPDATE "Seed" SET active = 0 WHERE id IN (${placeholders(stale.length)})`,
        ...stale
      );
  }

  async refreshChartsIfDue(log: Log): Promise<void> {
    const st = this.settings.state();
    if (
      st.chartsRefreshedAt &&
      Date.now() - st.chartsRefreshedAt.getTime() < CHART_REFRESH_DAYS * DAY_MS
    )
      return;
    await this.refreshCharts(log);
  }

  /** Pull current charts (Apple RSS + Last.fm). Uses no SoundCloud requests. */
  async refreshCharts(log: Log = (m) => this.logger.log(m)): Promise<number> {
    const s = this.settings.config();
    let created = 0;
    const add = async (refs: SongRef[], source: string) => {
      for (const [i, r] of refs.entries()) {
        const res = await this.upsertSongSeed(
          r.artist,
          r.title,
          source,
          PRIORITY.chart - Math.min(i, 99)
        );
        if (res?.created) created++;
      }
    };

    for (const country of s.appleCountries) {
      try {
        const r = await fetch(
          `https://rss.marketingtools.apple.com/api/v2/${country}/music/most-played/100/songs.json`,
          {
            signal: AbortSignal.timeout(15_000)
          }
        );
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const j = (await r.json()) as {
          feed?: { results?: { name: string; artistName: string }[] };
        };
        const refs = (j.feed?.results ?? []).map((x) => ({ artist: x.artistName, title: x.name }));
        await add(refs, "apple");
        log(`Apple ${country}: ${refs.length} chart songs`);
      } catch (e) {
        log(`Apple ${country} chart failed: ${(e as Error).message}`);
      }
    }

    if (this.lastfm.enabled) {
      try {
        const refs = await this.lastfm.chartTopTracks(100);
        await add(refs, "lastfm");
        log(`Last.fm chart: ${refs.length} songs`);
      } catch (e) {
        log(`Last.fm chart failed: ${(e as Error).message}`);
      }
      for (const tag of s.lastfmTags) {
        try {
          const refs = await this.lastfm.tagTopTracks(tag, 50);
          await add(refs, "lastfm");
          log(`Last.fm tag "${tag}": ${refs.length} songs`);
        } catch (e) {
          log(`Last.fm tag "${tag}" failed: ${(e as Error).message}`);
        }
      }
    } else {
      log("Last.fm disabled (no LASTFM_API_KEY)");
    }

    this.settings.updateState({ chartsRefreshedAt: new Date() });
    log(`Charts refreshed, ${created} new seeds`);
    return created;
  }

  /**
   * Seeds for one run: up to each bucket's quota of due seeds, capped at `total` (the budget left).
   * A run spends only the quotas, so several runs fit in one day's budget.
   */
  async pickSeeds(total: number, s: Settings): Promise<Seed[]> {
    if (total <= 0) return [];
    const now = new Date();
    const picked: Seed[] = [];
    const due = `active = 1 AND nextSearchAt <= ?`;
    const order = `ORDER BY priority DESC, nextSearchAt ASC`;

    for (const bucket of Object.keys(BUCKETS) as Bucket[]) {
      const take = Math.min(s.quotas[bucket], total - picked.length);
      if (take <= 0) continue;
      const sources = [...BUCKETS[bucket]];
      const rows = this.db.all(
        `SELECT * FROM "Seed" WHERE ${due} AND source IN (${placeholders(sources.length)}) ${order} LIMIT ?`,
        now,
        ...sources,
        take
      );
      picked.push(...rows.map(toSeed));
    }
    return picked;
  }

  async markSearched(seed: Seed, added: number, hits: number): Promise<void> {
    const emptyStreak = hits === 0 ? seed.emptyStreak + 1 : 0;
    const days = nextIntervalDays(seed.source, emptyStreak, seed.likes, seed.skips);
    this.db.run(
      `UPDATE "Seed" SET lastSearchedAt = ?, nextSearchAt = ?, emptyStreak = ?, hitCount = hitCount + ? WHERE id = ?`,
      new Date(),
      new Date(Date.now() + days * DAY_MS),
      emptyStreak,
      added,
      seed.id
    );
  }

  async list(opts: { q?: string; source?: string; take?: number }): Promise<Seed[]> {
    const q = opts.q?.trim();
    const where = ["active = 1"];
    const params: unknown[] = [];
    if (opts.source) {
      where.push("source = ?");
      params.push(opts.source);
    }
    if (q) {
      // instr: substring match like Prisma's `contains`, without LIKE wildcards in user input
      where.push("(instr(lower(query), lower(?)) > 0 OR instr(normKey, ?) > 0)");
      params.push(q, normalize(q));
    }
    return this.db
      .all(
        `SELECT * FROM "Seed" WHERE ${where.join(" AND ")} ORDER BY priority DESC, nextSearchAt ASC LIMIT ?`,
        ...params,
        Math.min(opts.take ?? 200, 500)
      )
      .map(toSeed);
  }

  async deactivate(id: number): Promise<void> {
    this.db.run(`UPDATE "Seed" SET active = 0 WHERE id = ?`, id);
  }

  byId(id: number): Seed | null {
    const r = this.db.get(`SELECT * FROM "Seed" WHERE id = ?`, id);
    return r ? toSeed(r) : null;
  }

  byKey(normKey: string): Seed | null {
    const r = this.db.get(`SELECT * FROM "Seed" WHERE normKey = ?`, normKey);
    return r ? toSeed(r) : null;
  }

  /** New seed row; the date columns are set here because their SQL defaults are text timestamps. */
  private insert(data: {
    kind: string;
    artist?: string | null;
    title?: string | null;
    query: string;
    normKey: string;
    source: string;
    priority: number;
    listeners?: number | null;
  }): Seed {
    const now = new Date();
    const { lastInsertRowid } = this.db.run(
      `INSERT INTO "Seed" (kind, artist, title, query, normKey, source, priority, listeners, nextSearchAt, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      data.kind,
      data.artist ?? null,
      data.title ?? null,
      data.query,
      data.normKey,
      data.source,
      data.priority,
      data.listeners ?? null,
      now,
      now
    );
    return this.byId(lastInsertRowid)!;
  }
}
