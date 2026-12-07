import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import type { Rating, WeightDto } from "../digest.schemas";
import { DAY_MS } from "../lib/candidate";
import { parseOriginal } from "../lib/text";
import { weightKeys } from "../lib/weights";
import { DigestDb, toTasteWeight, toTrack, type Seed, type Track } from "../digest.db";
import { PRIORITY, SeedsService } from "../seeds/seeds.service";
import { seedLabel } from "./ranking.service";

const value = (state: string) => (state === "liked" ? 1 : state === "skipped" ? -1 : 0);
/** Skipping one version says nothing against the song itself, so the seed (song) weight only counts likes. */
const seedValue = (state: string) => (state === "liked" ? 1 : 0);
const stateFor = (r: Rating) => (r === "like" ? "liked" : r === "skip" ? "skipped" : "new");

@Injectable()
export class FeedbackService {
  private readonly log = new Logger("Feedback");

  constructor(
    private readonly db: DigestDb,
    private readonly seeds: SeedsService
  ) {}

  /** Taste weights that move the ranking, strongest first. */
  weights(): WeightDto[] {
    return this.db
      .all(`SELECT * FROM "TasteWeight" WHERE weight != 0 ORDER BY weight DESC`)
      .map(toTasteWeight);
  }

  resetWeights(): void {
    this.db.run(`DELETE FROM "TasteWeight"`);
  }

  /** Rate a track; re-rating (Undo sets it back to "new") reverses the previous weight change. */
  rate(id: string, rating: Rating): void {
    const row = this.db.get(`SELECT * FROM "Track" WHERE id = ?`, id);
    if (!row) throw new NotFoundException(`Track ${id} not found`);
    const base = toTrack(row);
    const track = { ...base, seed: base.seedId != null ? this.seeds.byId(base.seedId) : null };
    const next = stateFor(rating);
    if (track.state === next) return;
    const delta = value(next) - value(track.state);
    const seedDelta = seedValue(next) - seedValue(track.state);

    for (const k of weightKeys({ ...track, seedLabel: seedLabel(track.seed) })) {
      const d = k.kind === "seed" ? seedDelta : delta;
      if (d === 0) continue;
      this.db.run(
        `INSERT INTO "TasteWeight" (kind, key, label, weight) VALUES (?, ?, ?, ?)
         ON CONFLICT(kind, key) DO UPDATE SET weight = weight + excluded.weight, label = excluded.label`,
        k.kind,
        k.key,
        k.label,
        d
      );
    }
    if (track.seed) {
      const likeDelta = (next === "liked" ? 1 : 0) - (track.state === "liked" ? 1 : 0);
      const skipDelta = (next === "skipped" ? 1 : 0) - (track.state === "skipped" ? 1 : 0);
      this.db.run(
        `UPDATE "Seed" SET likes = likes + ?, skips = skips + ? WHERE id = ?`,
        likeDelta,
        skipDelta,
        track.seed.id
      );
    }
    this.db.run(
      `UPDATE "Track" SET state = ?, ratedAt = ? WHERE id = ?`,
      next,
      next === "new" ? null : new Date(),
      id
    );

    if (next === "liked" && track.state !== "liked") {
      void this.onLike(track).catch((e: Error) =>
        this.log.warn(`Like follow-up failed: ${e.message}`)
      );
    }
  }

  /**
   * A liked remix makes its original a weekly seed and pulls similar songs from Last.fm.
   */
  private async onLike(track: Track & { seed: Seed | null }): Promise<void> {
    let seed: Seed | null = null;
    if (track.seed?.kind === "song") {
      this.db.run(
        `UPDATE "Seed" SET source = 'liked', active = 1, priority = ?, nextSearchAt = ? WHERE id = ?`,
        Math.max(track.seed.priority, PRIORITY.liked),
        new Date(Math.min(track.seed.nextSearchAt.getTime(), Date.now() + 7 * DAY_MS)),
        track.seed.id
      );
      seed = this.seeds.byId(track.seed.id);
    } else {
      const orig = parseOriginal(track.title);
      if (orig)
        seed =
          (await this.seeds.upsertSongSeed(orig.artist, orig.title, "liked", PRIORITY.liked))
            ?.seed ?? null;
    }
    if (seed) await this.seeds.expandSimilar(seed);
  }
}
