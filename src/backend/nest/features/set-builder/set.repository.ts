import { randomUUID } from "crypto";
import type { FolderPlaylist } from "./rekordbox-playlists";
import type { DjSet, DjSetSummary } from "./set-builder.schemas";

/**
 * Store of the DJ sets built in the app. An abstract class, used as the Nest
 * injection token (see led.module's TimelineRepository for why not a Symbol).
 */
export abstract class SetRepository {
  abstract list(): DjSetSummary[];
  abstract get(id: string): DjSet | null;
  /** `createdAt` orders the sets (newest first); given when importing a known order. */
  abstract create(name: string, createdAt?: number): DjSet;
  /**
   * Whether the sets in rekordbox were taken over once: not yet on fresh data (new
   * machine, wiped app data), the only case they come back from there.
   */
  abstract imported(): boolean;
  abstract markImported(): void;
  abstract rename(id: string, name: string): void;
  abstract delete(id: string): void;
  abstract saveTracks(id: string, trackIds: string[]): void;
  abstract saveTarget(id: string, target: (number | null)[]): void;
  /** Set id → the rekordbox playlist it is synced to. */
  abstract playlistIds(): Record<string, string>;
  abstract savePlaylistIds(ids: Record<string, string>): void;
  /** Playlist id → its set, of the ones a set had before: they may be in another library. */
  abstract earlierPlaylists(): Record<string, string>;
  /** The rekordbox playlists of deleted sets: the only ones a sync may remove there. */
  abstract removedPlaylistIds(): string[];
  /** Set id → the tracks its rekordbox playlist held after the last sync (to spot hand edits there). */
  abstract syncedTracks(): Record<string, string[]>;
  abstract saveSyncedTracks(tracks: Record<string, string[]>): void;
  /** The rekordbox library (master.db) the sets were last synced with. */
  abstract library(): string | null;
  abstract saveLibrary(file: string): void;

  /** Takes the sets over from rekordbox, once (imported()). */
  importPlaylists(playlists: FolderPlaylist[]): void {
    // list() is newest first: the folder's first playlist gets the newest time
    const now = Date.now();
    for (const [i, p] of playlists.entries()) {
      const { id } = this.create(p.name, now - i);
      this.saveTracks(id, p.trackIds);
      this.savePlaylistIds({ [id]: p.id });
      // or an edit here before the first sync looks like one made in rekordbox
      this.saveSyncedTracks({ [id]: p.trackIds });
    }
    this.markImported();
  }

  /** A new set with the tracks and energy target of `id`; null for an unknown set. */
  duplicate(id: string, name: string): DjSet | null {
    const source = this.get(id);
    if (!source) return null;
    const copy = this.create(name);
    this.saveTracks(copy.id, source.trackIds);
    this.saveTarget(copy.id, source.target);
    return this.get(copy.id);
  }
}

/** Fallback when better-sqlite3 can't load: sets live until the app closes. */
export class InMemorySetRepository extends SetRepository {
  private sets = new Map<string, DjSet>();
  private playlists: Record<string, string> = {};
  private synced: Record<string, string[]> = {};
  private removed = new Set<string>();
  private earlier: Record<string, string> = {};
  private wasImported = false;
  private syncedLibrary: string | null = null;

  list(): DjSetSummary[] {
    return [...this.sets.values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((s) => ({
        id: s.id,
        name: s.name,
        createdAt: s.createdAt,
        trackCount: s.trackIds.length
      }));
  }
  get(id: string): DjSet | null {
    const s = this.sets.get(id);
    return s ? { ...s, trackIds: [...s.trackIds], target: [...s.target] } : null;
  }
  create(name: string, createdAt = Date.now()): DjSet {
    const set: DjSet = { id: randomUUID(), name, createdAt, trackIds: [], target: [] };
    this.sets.set(set.id, set);
    return this.get(set.id)!;
  }
  imported(): boolean {
    return this.wasImported;
  }
  markImported(): void {
    this.wasImported = true;
  }
  rename(id: string, name: string): void {
    const s = this.sets.get(id);
    if (s) s.name = name;
  }
  delete(id: string): void {
    this.sets.delete(id);
    if (this.playlists[id]) this.removed.add(this.playlists[id]);
  }
  saveTracks(id: string, trackIds: string[]): void {
    const s = this.sets.get(id);
    if (s) s.trackIds = [...trackIds];
  }
  saveTarget(id: string, target: (number | null)[]): void {
    const s = this.sets.get(id);
    if (s) s.target = [...target];
  }
  playlistIds(): Record<string, string> {
    return Object.fromEntries(Object.entries(this.playlists).filter(([id]) => this.sets.has(id)));
  }
  savePlaylistIds(ids: Record<string, string>): void {
    for (const [id, playlist] of Object.entries(ids)) {
      const old = this.playlists[id];
      if (old && old !== playlist) this.earlier[old] = id;
      this.playlists[id] = playlist;
      // deleted while the sync ran
      if (!this.sets.has(id)) this.removed.add(playlist);
    }
  }
  earlierPlaylists(): Record<string, string> {
    return { ...this.earlier };
  }
  removedPlaylistIds(): string[] {
    const orphans = Object.keys(this.earlier).filter((p) => !this.sets.has(this.earlier[p]));
    return [...new Set([...this.removed, ...orphans])];
  }
  syncedTracks(): Record<string, string[]> {
    return Object.fromEntries(Object.entries(this.synced).filter(([id]) => this.sets.has(id)));
  }
  saveSyncedTracks(tracks: Record<string, string[]>): void {
    Object.assign(this.synced, tracks);
  }
  library(): string | null {
    return this.syncedLibrary;
  }
  saveLibrary(file: string): void {
    this.syncedLibrary = file;
  }
}

interface SqliteStatement {
  run(...params: unknown[]): unknown;
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}
interface SqliteDatabase {
  prepare(sql: string): SqliteStatement;
  exec(sql: string): void;
  pragma(source: string, options?: { simple: boolean }): unknown;
  transaction<A extends unknown[]>(fn: (...args: A) => void): (...args: A) => void;
}
type SqliteConstructor = new (path: string) => SqliteDatabase;

interface SetRow {
  id: string;
  name: string;
  createdAt: number;
  target: string;
}

/** Sets in their own SQLite file next to the show database. */
export class SqliteSetRepository extends SetRepository {
  private constructor(private readonly db: SqliteDatabase) {
    super();
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sets (
        id        TEXT PRIMARY KEY,
        name      TEXT NOT NULL,
        createdAt INTEGER NOT NULL,
        target    TEXT NOT NULL DEFAULT '[]'
      );
      CREATE TABLE IF NOT EXISTS set_tracks (
        setId     TEXT NOT NULL REFERENCES sets(id) ON DELETE CASCADE,
        position  INTEGER NOT NULL,
        contentId TEXT NOT NULL,
        PRIMARY KEY (setId, position)
      );
      CREATE TABLE IF NOT EXISTS removed_playlists (id TEXT PRIMARY KEY);
    `);
    const columns = this.db.prepare("PRAGMA table_info(sets)").all() as { name: string }[];
    if (!columns.some((c) => c.name === "rekordboxPlaylistId"))
      this.db.exec("ALTER TABLE sets ADD COLUMN rekordboxPlaylistId TEXT");
    if (!columns.some((c) => c.name === "rekordboxTracks"))
      this.db.exec("ALTER TABLE sets ADD COLUMN rekordboxTracks TEXT"); // JSON array of content IDs
    const marked = this.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'meta'").get();
    // both or neither: cut off in between, every set would be taken over from rekordbox a second time
    this.db.transaction(() => {
      this.db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
      // a store from before the marker: holding sets is proof enough
      if (!marked && this.db.prepare("SELECT 1 FROM sets LIMIT 1").get()) this.markImported();
    })();
  }

  /** Null when better-sqlite3 can't be loaded; a file that fails to open throws. */
  static tryOpen(dbPath: string): SqliteSetRepository | null {
    let Database: SqliteConstructor;
    try {
      Database = require("better-sqlite3") as SqliteConstructor;
    } catch {
      return null;
    }
    try {
      return new SqliteSetRepository(new Database(dbPath));
    } catch (error) {
      throw new Error(`Cannot open the set database ${dbPath}: ${(error as Error).message}`, {
        cause: error
      });
    }
  }

  list(): DjSetSummary[] {
    return this.db
      .prepare(
        `SELECT s.id, s.name, s.createdAt, COUNT(t.contentId) AS trackCount
         FROM sets s LEFT JOIN set_tracks t ON t.setId = s.id
         GROUP BY s.id ORDER BY s.createdAt DESC`
      )
      .all() as DjSetSummary[];
  }

  get(id: string): DjSet | null {
    const row = this.db.prepare("SELECT * FROM sets WHERE id = ?").get(id) as SetRow | undefined;
    if (!row) return null;
    const tracks = this.db
      .prepare("SELECT contentId FROM set_tracks WHERE setId = ? ORDER BY position")
      .all(id) as { contentId: string }[];
    let target: (number | null)[] = [];
    try {
      const parsed = JSON.parse(row.target);
      if (Array.isArray(parsed)) target = parsed.map((v) => (typeof v === "number" ? v : null));
    } catch {
      // a damaged curve: start without one
    }
    return {
      id: row.id,
      name: row.name,
      createdAt: row.createdAt,
      trackIds: tracks.map((t) => t.contentId),
      target
    };
  }

  create(name: string, createdAt = Date.now()): DjSet {
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO sets (id, name, createdAt, target) VALUES (?, ?, ?, '[]')")
      .run(id, name, createdAt);
    return this.get(id)!;
  }

  /** The key is from when it was set with the first set made. */
  imported(): boolean {
    return !!this.db.prepare("SELECT 1 FROM meta WHERE key = 'hadSets'").get();
  }

  markImported(): void {
    this.db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('hadSets', '1')").run();
  }

  /** All or nothing: cut off in between, the next start would make the first ones again. */
  importPlaylists(playlists: FolderPlaylist[]): void {
    this.db.transaction(() => super.importPlaylists(playlists))();
  }

  private meta(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
    return (row as { value: string } | undefined)?.value ?? null;
  }

  private saveMeta(key: string, value: string): void {
    this.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(key, value);
  }

  library(): string | null {
    return this.meta("library");
  }

  saveLibrary(file: string): void {
    this.saveMeta("library", file);
  }

  rename(id: string, name: string): void {
    this.db.prepare("UPDATE sets SET name = ? WHERE id = ?").run(name, id);
  }

  delete(id: string): void {
    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT OR IGNORE INTO removed_playlists (id)
           SELECT rekordboxPlaylistId FROM sets WHERE id = ? AND rekordboxPlaylistId IS NOT NULL`
        )
        .run(id);
      this.db.prepare("DELETE FROM sets WHERE id = ?").run(id);
    })();
  }

  saveTracks(id: string, trackIds: string[]): void {
    const clear = this.db.prepare("DELETE FROM set_tracks WHERE setId = ?");
    const insert = this.db.prepare(
      "INSERT INTO set_tracks (setId, position, contentId) VALUES (?, ?, ?)"
    );
    this.db.transaction(() => {
      clear.run(id);
      trackIds.forEach((contentId, i) => insert.run(id, i, contentId));
    })();
  }

  saveTarget(id: string, target: (number | null)[]): void {
    this.db.prepare("UPDATE sets SET target = ? WHERE id = ?").run(JSON.stringify(target), id);
  }

  playlistIds(): Record<string, string> {
    const rows = this.db
      .prepare("SELECT id, rekordboxPlaylistId FROM sets WHERE rekordboxPlaylistId IS NOT NULL")
      .all() as { id: string; rekordboxPlaylistId: string }[];
    return Object.fromEntries(rows.map((r) => [r.id, r.rekordboxPlaylistId]));
  }

  savePlaylistIds(ids: Record<string, string>): void {
    const update = this.db.prepare("UPDATE sets SET rekordboxPlaylistId = ? WHERE id = ?");
    const removed = this.db.prepare("INSERT OR IGNORE INTO removed_playlists (id) VALUES (?)");
    this.db.transaction(() => {
      const before = this.playlistIds();
      const changed = Object.keys(ids).filter((id) => before[id] && before[id] !== ids[id]);
      if (changed.length)
        this.saveMeta(
          "earlierPlaylists",
          JSON.stringify({
            ...this.earlierPlaylists(),
            ...Object.fromEntries(changed.map((id) => [before[id], id]))
          })
        );
      for (const [id, playlistId] of Object.entries(ids)) {
        const { changes } = update.run(playlistId, id) as { changes: number };
        if (!changes) removed.run(playlistId); // deleted while the sync ran
      }
    })();
  }

  earlierPlaylists(): Record<string, string> {
    return JSON.parse(this.meta("earlierPlaylists") ?? "{}") as Record<string, string>;
  }

  removedPlaylistIds(): string[] {
    const rows = this.db.prepare("SELECT id FROM removed_playlists").all() as { id: string }[];
    const sets = new Set(this.list().map((s) => s.id));
    const orphans = Object.entries(this.earlierPlaylists()).filter(([, set]) => !sets.has(set));
    return [...new Set([...rows.map((r) => r.id), ...orphans.map(([id]) => id)])];
  }

  syncedTracks(): Record<string, string[]> {
    const rows = this.db
      .prepare("SELECT id, rekordboxTracks FROM sets WHERE rekordboxTracks IS NOT NULL")
      .all() as { id: string; rekordboxTracks: string }[];
    return Object.fromEntries(rows.map((r) => [r.id, JSON.parse(r.rekordboxTracks) as string[]]));
  }

  saveSyncedTracks(tracks: Record<string, string[]>): void {
    const update = this.db.prepare("UPDATE sets SET rekordboxTracks = ? WHERE id = ?");
    this.db.transaction(() => {
      for (const [id, ids] of Object.entries(tracks)) update.run(JSON.stringify(ids), id);
    })();
  }
}
