import { Injectable, Logger } from "@nestjs/common";
import type { HistoricStatus } from "../digest.schemas";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DAY_MS } from "../lib/candidate";
import { parseCsv } from "../lib/csv";
import { songSeedKey } from "../lib/text";
import { DigestDb, placeholders, toHistoric } from "../digest.db";
import { digestDir } from "../paths";
import { SettingsService } from "../settings/settings.service";
import { LastfmService } from "./lastfm.service";
import { SeedsService } from "./seeds.service";

const BILLBOARD_URL =
  "https://raw.githubusercontent.com/utdata/rwd-billboard-data/main/data-out/hot-100-current.csv";
const CACHE_FILE = "billboard-hot-100.csv";
const MIN_WEEK = "1990-01-01";
const MAX_PEAK = 40;

/**
 * Builds the historic seed list: Billboard Hot 100 songs since 1990 (peak <= 40),
 * ranked by Last.fm listeners when a key is set (else by chart run), top N become seeds.
 * Runs in the background, uses no SoundCloud requests, and resumes Last.fm lookups if interrupted.
 */
@Injectable()
export class HistoricService {
  private readonly log = new Logger("Historic");
  private state: Omit<HistoricStatus, "builtAt"> = {
    running: false,
    phase: "idle",
    done: 0,
    total: 0,
    error: null
  };

  constructor(
    private readonly db: DigestDb,
    private readonly settings: SettingsService,
    private readonly seeds: SeedsService,
    private readonly lastfm: LastfmService
  ) {}

  async status(): Promise<HistoricStatus> {
    const st = this.settings.state();
    return { ...this.state, builtAt: st.historicBuiltAt?.toISOString() ?? null };
  }

  /** Start in the background; returns false if already running. */
  start(): boolean {
    if (this.state.running) return false;
    this.state = { running: true, phase: "download", done: 0, total: 0, error: null };
    void this.run()
      .catch((e: Error) => {
        this.state.error = e.message;
        this.log.error(`Historic build failed: ${e.message}`);
      })
      .finally(() => {
        this.state.running = false;
        if (!this.state.error) this.state.phase = "done";
      });
    return true;
  }

  private async loadCsv(): Promise<string> {
    const file = join(digestDir(), CACHE_FILE);
    if (existsSync(file) && Date.now() - statSync(file).mtimeMs < 90 * DAY_MS)
      return readFileSync(file, "utf8");
    this.log.log("Downloading Billboard Hot 100 dataset");
    const r = await fetch(BILLBOARD_URL, { signal: AbortSignal.timeout(120_000) });
    if (!r.ok) throw new Error(`Billboard dataset download failed: HTTP ${r.status}`);
    const text = await r.text();
    writeFileSync(file, text);
    return text;
  }

  private async run(): Promise<void> {
    const s = this.settings.config();

    // 1. Parse and aggregate per song.
    const rows = parseCsv(await this.loadCsv());
    const header = rows.shift() ?? [];
    const col = (name: string) => {
      const i = header.indexOf(name);
      if (i === -1) throw new Error(`Billboard CSV missing column "${name}"`);
      return i;
    };
    const [cWeek, cPos, cTitle, cArtist] = [
      col("chart_week"),
      col("current_week"),
      col("title"),
      col("performer")
    ];
    this.state.phase = "parse";
    const songs = new Map<string, { artist: string; title: string; peak: number; weeks: number }>();
    for (const r of rows) {
      if ((r[cWeek] ?? "") < MIN_WEEK) continue;
      const pos = Number(r[cPos]);
      if (!Number.isFinite(pos)) continue;
      const key = songSeedKey(r[cArtist], r[cTitle]);
      const cur = songs.get(key);
      if (cur) {
        cur.peak = Math.min(cur.peak, pos);
        cur.weeks++;
      } else songs.set(key, { artist: r[cArtist], title: r[cTitle], peak: pos, weeks: 1 });
    }

    // 2. Store new candidates.
    const existing = new Set(
      this.db
        .all<{ normKey: string }>(`SELECT normKey FROM "HistoricCandidate"`)
        .map((c) => c.normKey)
    );
    const fresh = [...songs.entries()]
      .filter(([k, v]) => v.peak <= MAX_PEAK && !existing.has(k))
      .map(([normKey, v]) => ({
        normKey,
        artist: v.artist,
        title: v.title,
        peak: v.peak,
        weeks: v.weeks,
        billboardScore: v.weeks * (101 - v.peak)
      }));
    this.db.tx(() => {
      for (const c of fresh) {
        this.db.run(
          `INSERT INTO "HistoricCandidate" (normKey, artist, title, peak, weeks, billboardScore) VALUES (?, ?, ?, ?, ?, ?)`,
          c.normKey,
          c.artist,
          c.title,
          c.peak,
          c.weeks,
          c.billboardScore
        );
      }
    });
    this.log.log(`${fresh.length} new historic candidates`);

    // 3. Last.fm listener lookup (resumable).
    if (this.lastfm.enabled) {
      const todo = this.db
        .all(`SELECT * FROM "HistoricCandidate" WHERE lookedUp = 0 ORDER BY billboardScore DESC`)
        .map(toHistoric);
      this.state.phase = "lastfm";
      this.state.total = todo.length;
      for (const c of todo) {
        let listeners: number | null = null;
        try {
          listeners = await this.lastfm.trackListeners(
            c.artist.replace(/\s+featuring\s+.*$/i, ""),
            c.title
          );
        } catch (e) {
          this.log.warn(
            `Last.fm lookup failed for ${c.artist} - ${c.title}: ${(e as Error).message}`
          );
          if (/rate limit|invalid api key/i.test((e as Error).message)) throw e;
        }
        this.db.run(
          `UPDATE "HistoricCandidate" SET listeners = ?, lookedUp = 1 WHERE id = ?`,
          listeners,
          c.id
        );
        this.state.done++;
      }
    }

    // 4. Select top N as seeds.
    this.state.phase = "select";
    const all = this.db.all(`SELECT * FROM "HistoricCandidate"`).map(toHistoric);
    all.sort(
      (a, b) => (b.listeners ?? -1) - (a.listeners ?? -1) || b.billboardScore - a.billboardScore
    );
    const top = all.slice(0, s.historicSize);
    const keep = new Set<number>();
    for (const [i, c] of top.entries()) {
      const priority = Math.round(100 - (i / top.length) * 100);
      const res = await this.seeds.upsertSongSeed(c.artist, c.title, "billboard", priority, {
        listeners: c.listeners
      });
      if (res) keep.add(res.seed.id);
    }
    this.db.run(
      `UPDATE "Seed" SET active = 0 WHERE source = 'billboard' AND active = 1 AND id NOT IN (${placeholders(keep.size)})`,
      ...keep
    );
    this.settings.updateState({ historicBuiltAt: new Date() });
    this.log.log(`Historic seed list built: ${keep.size} seeds`);
  }
}
