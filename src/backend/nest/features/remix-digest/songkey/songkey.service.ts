import { setting } from "../../song-analysis/data-dir";
import { Injectable } from "@nestjs/common";
import { toCamelot } from "../../set-builder/camelot";
import { DAY_MS } from "../lib/candidate";
import { DigestDb, toSeed } from "../digest.db";

/** FreqBlog's free tier is 1,000 lookups/month: 30 a day stays under it. */
const LOOKUPS_PER_RUN = 30;
/** A song FreqBlog did not know is asked again after this long (new songs get analyzed over time). */
const RETRY_MISS_DAYS = 14;
const UA = "remix-digest/1.0";

type Json = Record<string, unknown>;

/**
 * Original song key from FreqBlog. Stored on song seeds as a Camelot key; a remix without
 * a key in its title shows it as "~8A (original)". Does not touch the SoundCloud budget.
 */
@Injectable()
export class SongKeyService {
  /** One lookup batch at a time, so a run and the Feed button never ask for the same songs twice. */
  private busy = false;

  constructor(private readonly db: DigestDb) {}

  /** Original keys for every song in the feed now, without a run (no SoundCloud requests). */
  async lookupFeedKeys(): Promise<{ enabled: boolean; checked: number; found: number }> {
    if (!this.enabled) return { enabled: false, checked: 0, found: 0 };
    // 200 cap: FreqBlog's free tier is 1,000 lookups a month.
    const r = await this.fillSeedKeys(() => undefined, { limit: 200, feedOnly: true });
    return { enabled: true, ...r };
  }

  get enabled(): boolean {
    return !!setting("FREQBLOG_API_KEY")?.trim();
  }

  /**
   * Look up keys for song seeds that do not have one yet: each run up to LOOKUPS_PER_RUN, or with
   * `feedOnly` every song that has unrated feed tracks (the Feed's key-lookup button).
   */
  async fillSeedKeys(
    log: (m: string) => void,
    opts: { limit?: number; feedOnly?: boolean } = {}
  ): Promise<{ checked: number; found: number }> {
    if (!this.enabled || this.busy) return { checked: 0, found: 0 };
    this.busy = true;
    try {
      return await this.fill(log, opts.limit ?? LOOKUPS_PER_RUN, !!opts.feedOnly);
    } finally {
      this.busy = false;
    }
  }

  private async fill(
    log: (m: string) => void,
    limit: number,
    feedOnly: boolean
  ): Promise<{ checked: number; found: number }> {
    const seeds = this.db
      .all(
        `SELECT * FROM "Seed"
         WHERE kind = 'song' AND active = 1 AND artist IS NOT NULL AND title IS NOT NULL AND originalKey IS NULL
           AND (keyCheckedAt IS NULL OR keyCheckedAt < ?)
           ${feedOnly ? `AND EXISTS (SELECT 1 FROM "Track" t WHERE t.seedId = "Seed".id AND t.state = 'new')` : ""}
         -- Songs with the most feed tracks first: their key filters the most of the feed.
         ORDER BY (SELECT COUNT(*) FROM "Track" t WHERE t.seedId = "Seed".id AND t.state = 'new') DESC,
           priority DESC
         LIMIT ?`,
        new Date(Date.now() - RETRY_MISS_DAYS * DAY_MS),
        limit
      )
      .map(toSeed);
    let found = 0;
    for (const seed of seeds) {
      let key: string | null;
      try {
        key = await this.lookup(seed.artist!, seed.title!);
      } catch (e) {
        log(`Original key lookup stopped: ${(e as Error).message}`);
        break;
      }
      this.db.run(
        `UPDATE "Seed" SET originalKey = ?, keyCheckedAt = ? WHERE id = ?`,
        key,
        new Date(),
        seed.id
      );
      if (key) found++;
    }
    if (seeds.length) log(`Original keys: found ${found} of ${seeds.length} songs`);
    return { checked: seeds.length, found };
  }

  /** Camelot key of the original song, or null when FreqBlog does not know it. Throws on auth/quota errors. */
  async lookup(artist: string, title: string): Promise<string | null> {
    const apiKey = setting("FREQBLOG_API_KEY")?.trim();
    if (!apiKey) return null;
    const u = new URL("https://api.freqblog.com/lookup");
    u.searchParams.set("track", title);
    u.searchParams.set("artist", artist);
    u.searchParams.set("wait", "20"); // songs not analyzed yet are queued; wait for the inline result
    const r = await fetch(u, {
      headers: { "X-Api-Key": apiKey, "User-Agent": UA },
      signal: AbortSignal.timeout(30_000)
    });
    if (r.status === 404 || r.status === 202) return null; // 202 = still queued: a miss, retried after RETRY_MISS_DAYS
    if (!r.ok) throw new Error(`FreqBlog returned ${r.status}`);
    const j = (await r.json().catch(() => ({}))) as Json;
    // Live responses (checked 2026-12-06) are flat ({ camelot: "12B", key: "E-Major" }); older docs nest them under audio_features.
    const f = (
      j.audio_features && typeof j.audio_features === "object" ? j.audio_features : j
    ) as Json;
    const str = (v: unknown) => (typeof v === "string" ? v : null);
    return toCamelot(str(f.camelot)) ?? toCamelot(str(f.key));
  }

}
