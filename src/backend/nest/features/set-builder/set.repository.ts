import { randomUUID } from "crypto";
import type { DjSet, DjSetSummary } from "./set-builder.schemas";

/**
 * Store of the DJ sets built in the app. An abstract class, used as the Nest
 * injection token (see led.module's TimelineRepository for why not a Symbol).
 */
export abstract class SetRepository {
  abstract list(): DjSetSummary[];
  abstract get(id: string): DjSet | null;
  abstract create(name: string): DjSet;
  abstract rename(id: string, name: string): void;
  abstract delete(id: string): void;
  abstract saveTracks(id: string, trackIds: string[]): void;
  abstract saveTarget(id: string, target: (number | null)[]): void;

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
  create(name: string): DjSet {
    const set: DjSet = { id: randomUUID(), name, createdAt: Date.now(), trackIds: [], target: [] };
    this.sets.set(set.id, set);
    return this.get(set.id)!;
  }
  rename(id: string, name: string): void {
    const s = this.sets.get(id);
    if (s) s.name = name;
  }
  delete(id: string): void {
    this.sets.delete(id);
  }
  saveTracks(id: string, trackIds: string[]): void {
    const s = this.sets.get(id);
    if (s) s.trackIds = [...trackIds];
  }
  saveTarget(id: string, target: (number | null)[]): void {
    const s = this.sets.get(id);
    if (s) s.target = [...target];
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
    `);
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

  create(name: string): DjSet {
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO sets (id, name, createdAt, target) VALUES (?, ?, ?, '[]')")
      .run(id, name, Date.now());
    return this.get(id)!;
  }

  rename(id: string, name: string): void {
    this.db.prepare("UPDATE sets SET name = ? WHERE id = ?").run(name, id);
  }

  delete(id: string): void {
    this.db.prepare("DELETE FROM sets WHERE id = ?").run(id);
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
}
