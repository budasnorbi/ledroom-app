import z from "zod";
import type { SqliteSetRepository } from "../set-builder/set.repository";
import { SyncDocs, touch } from "./sync-docs";

const SET = "set:";
/** A DJ set; null: deleted. Its rekordbox playlist is each computer's own. */
const SetDocSchema = z
  .object({
    name: z.string(),
    createdAt: z.number(),
    trackIds: z.array(z.string()),
    target: z.array(z.number().nullable())
  })
  .nullable();
export type SetDoc = z.infer<typeof SetDocSchema>;
export const isSet = (key: string) => key.startsWith(SET);

/** The DJ sets, one document each, on a connection of its own (`repo`). */
export class SetDocs extends SyncDocs {
  // a getter: the build (swc) puts a field with a value before super(), which throws
  protected get triggers() {
    return {
      sync_set_insert: `AFTER INSERT ON sets BEGIN ${touch("'set:' || NEW.id")} END`,
      sync_set_delete: `AFTER DELETE ON sets BEGIN ${touch("'set:' || OLD.id")} END`,
      sync_set_update: `AFTER UPDATE ON sets
      WHEN (NEW.name, NEW.createdAt, NEW.target) IS NOT (OLD.name, OLD.createdAt, OLD.target)
      BEGIN ${touch("'set:' || NEW.id")} END`,
      sync_track_insert: `AFTER INSERT ON set_tracks BEGIN ${touch("'set:' || NEW.setId")} END`,
      sync_track_delete: `AFTER DELETE ON set_tracks BEGIN ${touch("'set:' || OLD.setId")} END`
    };
  }

  constructor(private readonly repo: SqliteSetRepository) {
    super(repo.db);
  }

  owns(key: string): boolean {
    return isSet(key);
  }

  protected localKeys(): string[] {
    return this.repo.list().map((s) => SET + s.id);
  }

  protected readDoc(key: string): SetDoc {
    const set = this.repo.get(key.slice(SET.length));
    if (!set) return null;
    const { name, createdAt, trackIds, target } = set;
    return { name, createdAt, trackIds, target };
  }

  protected takeDoc(key: string, doc: unknown): void {
    const id = key.slice(SET.length);
    const set = SetDocSchema.parse(doc);
    if (!set) return this.repo.delete(id);
    // rekordboxTracks "[]": its songs count as never been in this rekordbox, not as deleted from it
    this.db
      .prepare(
        `INSERT INTO sets (id, name, createdAt, target, rekordboxTracks) VALUES (?, ?, ?, ?, '[]')
         ON CONFLICT (id) DO UPDATE SET
           name = excluded.name, createdAt = excluded.createdAt, target = excluded.target`
      )
      .run(id, set.name, set.createdAt, JSON.stringify(set.target));
    this.repo.saveTracks(id, set.trackIds);
    this.repo.markImported(); // else the next start makes them again from rekordbox's playlists
  }

  /**
   * Before a join: sets both have under the same name (each computer took them over from the same
   * rekordbox playlists) become one set, with the hub's id. They keep their playlist here.
   */
  adopt(hub: Record<string, SetDoc>): void {
    this.inTransaction(() => {
      const own = this.repo.list();
      const taken = new Set(own.map((s) => s.id));
      for (const [key, set] of Object.entries(hub)) {
        const id = key.slice(SET.length);
        const same = own.find((s) => s.name === set?.name && !hub[SET + s.id] && taken.has(s.id));
        if (!same || taken.has(id)) continue;
        this.db
          .prepare(
            `INSERT INTO sets (id, name, createdAt, target, rekordboxPlaylistId, rekordboxTracks)
             SELECT ?, name, createdAt, target, rekordboxPlaylistId, rekordboxTracks FROM sets WHERE id = ?`
          )
          .run(id, same.id);
        this.db.prepare("UPDATE set_tracks SET setId = ? WHERE setId = ?").run(id, same.id);
        this.db.prepare("DELETE FROM sets WHERE id = ?").run(same.id);
        this.db
          .prepare("UPDATE meta SET value = replace(value, ?, ?) WHERE key = 'earlierPlaylists'")
          .run(same.id, id);
        taken.delete(same.id);
        taken.add(id);
      }
    });
  }
}
