import { ConflictException, Injectable, Logger, OnApplicationBootstrap } from "@nestjs/common";
import type { DigestConfig, StatusDto } from "../digest.schemas";
import { DAY_MS, evaluateCandidate, type SeedContext } from "../lib/candidate";
import { parseTrackKey } from "../lib/title-key";
import { DigestDb, placeholders, toRun, type Seed } from "../digest.db";
import { HistoricService } from "../seeds/historic.service";
import { LastfmService } from "../seeds/lastfm.service";
import { SeedsService } from "../seeds/seeds.service";
import { SongKeyService } from "../songkey/songkey.service";
import { SettingsService } from "../settings/settings.service";
import { BudgetExceededError, BudgetService } from "../soundcloud/budget.service";
import { ScError, SoundcloudService } from "../soundcloud/soundcloud.service";

/** Requests kept free for a client_id re-extraction (homepage + 2 bundles). */
const CLIENT_ID_RESERVE = 3;

interface RunStats {
  seedsSearched: number;
  tracksSeen: number;
  tracksAdded: number;
}

/**
 * A run, started with Run now on the feed: refresh chart seeds (weekly) -> search the due seeds
 * -> filter + store candidates -> drop old low-play tracks.
 */
@Injectable()
export class CollectorService implements OnApplicationBootstrap {
  private readonly logger = new Logger("Collector");
  private running = false;

  constructor(
    private readonly db: DigestDb,
    private readonly settings: SettingsService,
    private readonly budget: BudgetService,
    private readonly sc: SoundcloudService,
    private readonly seeds: SeedsService,
    private readonly songKeys: SongKeyService,
    private readonly historic: HistoricService,
    private readonly lastfm: LastfmService
  ) {}

  get isRunning(): boolean {
    return this.running;
  }

  /** Runs left "running" by a crash or by closing the app are marked failed. */
  onApplicationBootstrap(): void {
    try {
      this.db.run(
        `UPDATE "Run" SET status = 'failed', error = 'Interrupted (app closed)', finishedAt = ? WHERE status = 'running'`,
        new Date()
      );
    } catch (e) {
      // database unavailable: the page shows why, the rest of LEDroom still starts
      this.logger.error((e as Error).message);
    }
  }

  /** Start a run in the background and return its id. */
  start(): number {
    if (this.running) throw new ConflictException("A run is already in progress");
    this.running = true;
    const { lastInsertRowid: runId } = this.db.run(
      `INSERT INTO "Run" (startedAt, status) VALUES (?, 'running')`,
      new Date()
    );
    void this.execute(runId).finally(() => {
      this.running = false;
    });
    return runId;
  }

  private async execute(runId: number): Promise<void> {
    const log = (m: string) => this.logger.log(m);
    const stats: RunStats = { seedsSearched: 0, tracksSeen: 0, tracksAdded: 0 };
    const usedBefore = this.budget.used();
    let status: "ok" | "partial" | "failed" | "skipped" = "ok";
    let error: string | null = null;

    try {
      const st = this.settings.state();
      if (st.backoffUntil && st.backoffUntil > new Date()) {
        status = "skipped";
        error = `Backing off until ${st.backoffUntil.toLocaleString("sv-SE")} after an earlier error`;
        log(error);
        return;
      }
      const s = this.settings.config();
      await this.seeds.syncGenreSeeds();
      try {
        await this.seeds.refreshChartsIfDue(log);
      } catch (e) {
        log(`Chart refresh failed: ${(e as Error).message}`);
      }
      try {
        await this.songKeys.fillSeedKeys(log);
      } catch (e) {
        log(`Original key lookup failed: ${(e as Error).message}`);
      }

      const searches = Math.max(0, this.budget.remaining() - CLIENT_ID_RESERVE);
      const picked = await this.seeds.pickSeeds(searches, s);
      log(`Budget left ${this.budget.remaining()}, searching ${picked.length} seeds`);
      for (const seed of picked) {
        if (this.budget.remaining() <= CLIENT_ID_RESERVE - 1) break;
        await this.searchSeed(seed, s, log, stats);
      }

      const removed = this.cleanup(s);
      if (removed) log(`Removed ${removed} old tracks under ${s.minPlays} plays`);
    } catch (e) {
      if (e instanceof BudgetExceededError) {
        status = "partial";
        log(e.message);
      } else if (e instanceof ScError) {
        status = "failed";
        error = `${e.kind}: ${e.message}`;
        log(`Stopped: ${error}`);
        if (e.kind === "rate_limit" || e.kind === "schema") {
          const until = new Date();
          until.setDate(until.getDate() + 1);
          until.setHours(0, 0, 0, 0);
          this.settings.updateState({ backoffUntil: until });
          log(`Backing off until ${until.toLocaleString("sv-SE")}`);
        }
      } else {
        status = "failed";
        error = (e as Error).message ?? String(e);
        log(`Stopped: ${error}`);
        this.logger.error(e);
      }
    } finally {
      const requestsUsed = Math.max(0, this.budget.used() - usedBefore);
      log(
        `Done: ${status}, ${requestsUsed} SoundCloud requests, ${stats.seedsSearched} seeds, ` +
          `${stats.tracksSeen} results, ${stats.tracksAdded} new tracks`
      );
      this.db.run(
        `UPDATE "Run" SET status = ?, error = ?, finishedAt = ?, tracksAdded = ? WHERE id = ?`,
        status,
        error,
        new Date(),
        stats.tracksAdded,
        runId
      );
    }
  }

  private async searchSeed(
    seed: Seed,
    s: DigestConfig,
    log: (m: string) => void,
    stats: RunStats
  ): Promise<void> {
    const results = await this.sc.searchTracks(seed.query, {
      createdAt: seed.kind === "genre" ? "last_month" : undefined
    });
    stats.seedsSearched++;
    stats.tracksSeen += results.length;

    const ctx: SeedContext = {
      kind: seed.kind === "song" ? "song" : "genre",
      artist: seed.artist,
      title: seed.title
    };
    const now = new Date();
    const existing = new Map(
      this.db
        .all<{ id: string; state: string }>(
          `SELECT id, state FROM "Track" WHERE id IN (${placeholders(results.length)})`,
          ...results.map((r) => r.id)
        )
        .map((t) => [t.id, t])
    );

    let added = 0;
    let hits = 0;
    for (const raw of results) {
      const ex = existing.get(raw.id);
      if (ex) {
        if (ex.state !== "skipped") hits++;
        // search results carry fresh counts: free stats update
        this.db.run(
          `UPDATE "Track" SET plays = ?, likes = ?, reposts = ?, comments = ? WHERE id = ?`,
          raw.plays,
          raw.likes,
          raw.reposts,
          raw.comments,
          raw.id
        );
        continue;
      }
      const ev = evaluateCandidate(raw, ctx, s, now);
      if (!ev.ok) continue;
      this.db.run(
        `INSERT INTO "Track" (id, title, uploader, uploaderId, permalinkUrl, artworkUrl, genre, tags, durationMs,
             uploadedAt, firstSeenAt, type, remixer, camelotKey, downloadUrl, downloadSource,
             plays, likes, reposts, comments, seedId)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        raw.id,
        raw.title,
        raw.uploader,
        raw.uploaderId,
        raw.permalinkUrl,
        raw.artworkUrl,
        raw.genre,
        raw.tags,
        raw.durationMs,
        raw.uploadedAt,
        now,
        ev.type,
        ev.remixer,
        parseTrackKey(raw)?.camelot ?? null,
        ev.download.url,
        ev.download.source,
        raw.plays,
        raw.likes,
        raw.reposts,
        raw.comments,
        seed.id
      );
      added++;
      hits++;
    }
    stats.tracksAdded += added;
    await this.seeds.markSearched(seed, added, hits);
    log(`"${seed.query}" [${seed.source}]: ${results.length} results, ${added} new`);
  }

  /** Tracks past the grace window that never reached minPlays are dropped. */
  private cleanup(s: DigestConfig): number {
    return this.db.run(
      `DELETE FROM "Track" WHERE state = 'new' AND uploadedAt < ? AND plays <= ?`,
      new Date(Date.now() - s.graceDays * DAY_MS),
      s.minPlays
    ).changes;
  }

  /** What the feed header and status banner show. */
  async status(): Promise<StatusDto> {
    const s = this.settings.get();
    const st = this.settings.state();
    const recent = this.db
      .all(
        `SELECT * FROM "Run" WHERE status NOT IN ('running', 'skipped') ORDER BY id DESC LIMIT 10`
      )
      .map(toRun);
    let failCount = 0;
    while (failCount < recent.length && recent[failCount].status === "failed") failCount++;
    const count = (sql: string, ...params: unknown[]) =>
      this.db.get<{ n: number }>(sql, ...params)?.n ?? 0;
    const last = recent[0];
    return {
      budget: { used: this.budget.used(), limit: this.budget.limit(), date: this.budget.today() },
      running: this.running,
      backoffUntil:
        st.backoffUntil && st.backoffUntil > new Date() ? st.backoffUntil.toISOString() : null,
      failing: failCount
        ? { count: failCount, error: last.error, at: last.startedAt.toISOString() }
        : null,
      lastRun: last
        ? {
            status: last.status,
            finishedAt: (last.finishedAt ?? last.startedAt).toISOString(),
            tracksAdded: last.tracksAdded
          }
        : null,
      counts: {
        seeds: count(`SELECT count(*) AS n FROM "Seed" WHERE active = 1`),
        tracks: count(`SELECT count(*) AS n FROM "Track"`),
        unrated: count(`SELECT count(*) AS n FROM "Track" WHERE state = 'new'`),
        visible: count(
          `SELECT count(*) AS n FROM "Track" WHERE state = 'new' AND plays > ?`,
          s.minPlays
        )
      },
      historic: await this.historic.status(),
      lastfmEnabled: this.lastfm.enabled,
      clientIdSource: this.sc.clientIdSource(st.clientId),
      chartsRefreshedAt: st.chartsRefreshedAt?.toISOString() ?? null
    };
  }
}
