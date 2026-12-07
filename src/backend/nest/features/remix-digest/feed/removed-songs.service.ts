import { Injectable, NotFoundException } from "@nestjs/common";
import type { RemoveSongBody } from "../digest.schemas";
import { parseOriginal } from "../lib/text";
import { DigestDb, placeholders, toRemovedSong, toSeed } from "../digest.db";

const SEED_GROUP = "seed:";

/**
 * "I have this song already": hides every version of a song from the feed, stops searching its seed,
 * and keeps versions found later out (see RankingService.withoutRemoved). Restore (the feed's Undo) reverts it.
 */
@Injectable()
export class RemovedSongsService {
  constructor(private readonly db: DigestDb) {}

  remove(b: RemoveSongBody): void {
    // Feed groups found through a song seed are keyed "seed:<normKey>".
    const seedRow = b.key.startsWith(SEED_GROUP)
      ? this.db.get(`SELECT * FROM "Seed" WHERE normKey = ?`, b.key.slice(SEED_GROUP.length))
      : undefined;
    const seed = seedRow ? toSeed(seedRow) : null;
    const title = seed?.title ?? parseOriginal(b.label)?.title ?? b.label;
    const ids = this.db
      .all<{
        id: string;
      }>(
        `SELECT id FROM "Track" WHERE state = 'new' AND id IN (${placeholders(b.trackIds.length)})`,
        ...b.trackIds
      )
      .map((t) => t.id);

    this.db.tx(() => {
      this.db.run(
        `INSERT INTO "RemovedSong" (key, label, title, seedKey, trackIds, removedAt) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET label = excluded.label, title = excluded.title, seedKey = excluded.seedKey,
           trackIds = excluded.trackIds, removedAt = excluded.removedAt`,
        b.key,
        b.label,
        title,
        seed?.normKey ?? null,
        ids.join(","),
        new Date()
      );
      this.db.run(
        `UPDATE "Track" SET state = 'removed' WHERE id IN (${placeholders(ids.length)})`,
        ...ids
      );
      if (seed) this.db.run(`UPDATE "Seed" SET active = 0 WHERE id = ?`, seed.id);
    });
  }

  restore(key: string): void {
    const row = this.db.get(`SELECT * FROM "RemovedSong" WHERE key = ?`, key);
    if (!row) throw new NotFoundException("Song is not in the removed list");
    const r = toRemovedSong(row);
    const ids = r.trackIds ? r.trackIds.split(",") : [];
    this.db.tx(() => {
      this.db.run(
        `UPDATE "Track" SET state = 'new' WHERE state = 'removed' AND id IN (${placeholders(ids.length)})`,
        ...ids
      );
      if (r.seedKey) this.db.run(`UPDATE "Seed" SET active = 1 WHERE normKey = ?`, r.seedKey);
      this.db.run(`DELETE FROM "RemovedSong" WHERE key = ?`, key);
    });
  }
}
