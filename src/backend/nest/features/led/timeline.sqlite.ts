import { randomUUID } from "crypto";
import fs from "fs";
import { roundAutomation } from "./automation";
import { StoredRegionSchema } from "./led.schemas";
import { RegionInput, SongSettings, StoredRegion, WledDevice, WledDeviceInput } from "./led.types";
import { SONG_DATA, type SongDataName, TimelineRepository } from "./timeline.repository";

// Minimal structural types for the bits of better-sqlite3 we use, so this file
// compiles without the (native) package installed. The real module is loaded
// at runtime via require() in tryOpen().
interface SqliteStatement {
  run(...params: unknown[]): unknown;
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}
export interface SqliteDatabase {
  prepare(sql: string): SqliteStatement;
  exec(sql: string): void;
  pragma(source: string, options?: { simple: boolean }): unknown;
  transaction<T>(fn: () => T): (() => T) & { immediate(): T };
}
type SqliteConstructor = new (path: string) => SqliteDatabase;

interface RegionRow {
  id: string;
  songId: string;
  label: string;
  startMs: number;
  endMs: number;
  layer: number;
  effect: string;
  spread: string | null;
  stripGroup: string | null;
  automation: string | null;
  parentId: string | null;
  groupId: string | null;
  hidden: number;
}

/**
 * Databases below this version have the first dev-only `regions` layout, which is
 * dropped and recreated once. NEVER raise it: every database below it loses all its
 * saved shows. Change the layout with the ALTER TABLE checks in the constructor.
 */
const RESET_BELOW_VERSION = 2;

/**
 * SQLite-backed timeline store via better-sqlite3 (synchronous, fast, no server).
 * `effect` is stored as a JSON column holding the WLED segment settings.
 *
 * Construct via {@link SqliteTimelineRepository.tryOpen} so a missing/unbuilt
 * native module degrades gracefully to the in-memory fallback instead of
 * crashing backend boot.
 */
export class SqliteTimelineRepository extends TimelineRepository {
  private dataVersion: unknown;

  private constructor(
    /** Its tables have triggers while the NAS sync is on (nas-sync/show-docs.ts): a new column goes there too. */
    readonly db: SqliteDatabase,
    dbPath: string
  ) {
    super();
    this.db.pragma("journal_mode = WAL");
    const version = this.db.pragma("user_version", { simple: true }) as number;
    if (version < RESET_BELOW_VERSION) {
      this.db.exec(`DROP TABLE IF EXISTS regions; PRAGMA user_version = ${RESET_BELOW_VERSION};`);
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS regions (
        id       TEXT PRIMARY KEY,
        songId   TEXT NOT NULL,
        startMs  REAL NOT NULL,
        endMs    REAL NOT NULL,
        effect   TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_regions_song ON regions(songId);
      CREATE TABLE IF NOT EXISTS devices (
        id        TEXT PRIMARY KEY,
        name      TEXT NOT NULL,
        host      TEXT NOT NULL,
        latencyMs INTEGER NOT NULL,
        idle      TEXT NOT NULL,
        x         REAL,
        y         REAL,
        rotation  REAL NOT NULL DEFAULT 0,
        variation TEXT
      );
      DROP TABLE IF EXISTS stage_strips;
      CREATE TABLE IF NOT EXISTS song_settings (
        songId TEXT PRIMARY KEY,
        data   TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS app_settings (
        key  TEXT PRIMARY KEY,
        data TEXT NOT NULL
      );
    `);
    // Regions saved before automation existed: add the column (no curves).
    const regionColumns = this.db.prepare("PRAGMA table_info(regions)").all() as { name: string }[];
    if (!regionColumns.some((c) => c.name === "automation")) {
      this.db.exec("ALTER TABLE regions ADD COLUMN automation TEXT;");
    }
    // Regions saved before they had a name get one when the column is added.
    if (!regionColumns.some((c) => c.name === "label")) {
      this.db.exec("ALTER TABLE regions ADD COLUMN label TEXT NOT NULL DEFAULT 'Region';");
    }
    if (!regionColumns.some((c) => c.name === "layer")) {
      this.db.exec("ALTER TABLE regions ADD COLUMN layer INTEGER NOT NULL DEFAULT 0;");
    }
    // melody notes of the removed melody follow
    if (regionColumns.some((c) => c.name === "notes")) {
      this.db.exec("ALTER TABLE regions DROP COLUMN notes;");
    }
    // linked regions: a child row keeps its placement and its parent (no look of its own)
    if (!regionColumns.some((c) => c.name === "parentId")) {
      this.db.exec("ALTER TABLE regions ADD COLUMN parentId TEXT;");
    }
    // grouped regions (selected, moved and copied as one)
    if (!regionColumns.some((c) => c.name === "groupId")) {
      this.db.exec("ALTER TABLE regions ADD COLUMN groupId TEXT;");
    }
    // eye off on the waveform: the region plays nothing
    if (!regionColumns.some((c) => c.name === "hidden")) {
      this.db.exec("ALTER TABLE regions ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;");
    }
    if (regionColumns.some((c) => c.name === "linkId")) this.migrateLinkGroups();
    // how a region spreads over the scene (canvas.ts)
    if (!regionColumns.some((c) => c.name === "spread")) {
      this.db.exec("ALTER TABLE regions ADD COLUMN spread TEXT;");
    }
    // the strip group a region plays on (none: every strip)
    if (!regionColumns.some((c) => c.name === "stripGroup")) {
      this.db.exec("ALTER TABLE regions ADD COLUMN stripGroup TEXT;");
    }
    // Regions named the strip and segment they play on before they played on the whole scene.
    if (regionColumns.some((c) => c.name === "deviceId")) this.dropRegionTargets(dbPath);
    // Devices saved before they had a stage position: add the columns (unplaced).
    const columns = this.db.prepare("PRAGMA table_info(devices)").all() as { name: string }[];
    // each by itself: cut off after the first, the others would be missing for good
    for (const [name, type] of [
      ["x", "REAL"],
      ["y", "REAL"],
      ["rotation", "REAL NOT NULL DEFAULT 0"]
    ])
      if (!columns.some((c) => c.name === name))
        this.db.exec(`ALTER TABLE devices ADD COLUMN ${name} ${type};`);
    if (!columns.some((c) => c.name === "mac")) {
      this.db.exec("ALTER TABLE devices ADD COLUMN mac TEXT;");
    }
    if (!columns.some((c) => c.name === "variation")) {
      this.db.exec("ALTER TABLE devices ADD COLUMN variation TEXT;");
    }
    this.splitSongData();
    this.changedOutside(); // from here on
  }

  /**
   * Earlier versions kept every song's data under one key: each song gets its own entry and the
   * key goes (its value stays as `<name>BeforeSplit`), all in one transaction. One found after that is from an earlier version opened
   * since, so what it holds is newer than the entries.
   */
  private splitSongData(): void {
    for (const name of SONG_DATA) {
      try {
        const isSplit = () => this.getAppData(`${name}Split`) === true;
        if (isSplit() && !this.getAppData(name)) continue;
        this.inTransaction(() => {
          // read in here: another program opening the shows may have split them just now
          const old = this.getAppData(name) as
            Record<string, unknown> | { songId: string }[] | null;
          const again = isSplit();
          const songs: (readonly [string, unknown])[] = Array.isArray(old)
            ? old.map((e) => [e.songId, e] as const)
            : Object.entries(old ?? {});
          for (const [songId, data] of songs) {
            // saved after a split that failed, or before the earlier version was opened
            const own = this.getSongData(name, songId);
            if (own === null) this.saveSongData(name, songId, data);
            else if (name === "offMarks") {
              const marks = [own, data] as unknown[][];
              this.saveSongData(name, songId, (again ? marks : marks.reverse()).flat());
            } else if (again) this.saveSongData(name, songId, data);
          }
          // the first one is kept aside: training data, and no backup has been made of it yet
          this.db
            .prepare("UPDATE OR IGNORE app_settings SET key = ? WHERE key = ?")
            .run(`${name}BeforeSplit`, name);
          this.db.prepare("DELETE FROM app_settings WHERE key = ?").run(name);
          this.saveAppData(`${name}Split`, true);
        });
      } catch (error) {
        // damaged, or the disk is full: it stays as it is, and must not keep the shows from opening
        console.warn(`${name} not split by song: ${(error as Error).message}`);
      }
    }
  }

  /**
   * Returns null if better-sqlite3 cannot be loaded (not installed / not rebuilt for
   * Electron). A database that fails to open or migrate throws: falling back to the
   * in-memory store would silently lose every edit of the session.
   */
  static tryOpen(dbPath: string): SqliteTimelineRepository | null {
    let Database: SqliteConstructor;
    try {
      // Lazy require so the backend boots even when the native binary is absent.
      Database = require("better-sqlite3") as SqliteConstructor;
    } catch {
      return null;
    }
    try {
      return new SqliteTimelineRepository(new Database(dbPath), dbPath);
    } catch (error) {
      throw new Error(`Cannot open the show database ${dbPath}: ${(error as Error).message}`, {
        cause: error
      });
    }
  }

  /**
   * Regions linked by an earlier version (a shared `linkId`, each with a full copy
   * of the look): the earliest of each group becomes the parent, the others its
   * children. The old column goes afterwards.
   */
  private migrateLinkGroups(): void {
    const rows = this.db
      .prepare("SELECT id, linkId FROM regions WHERE linkId IS NOT NULL ORDER BY startMs")
      .all() as { id: string; linkId: string }[];
    const parents = new Map<string, string>();
    const setChild = this.db.prepare(
      "UPDATE regions SET parentId = ?, effect = 'null', label = '', automation = NULL WHERE id = ?"
    );
    for (const { id, linkId } of rows) {
      const parent = parents.get(linkId);
      if (parent) setChild.run(parent, id);
      else parents.set(linkId, id);
    }
    this.db.exec("ALTER TABLE regions DROP COLUMN linkId;");
  }

  /**
   * Takes the strip and segment off the regions: they play on the whole scene. An
   * app version from before can't open the database after this, so a copy is kept
   * next to it first.
   */
  private dropRegionTargets(dbPath: string): void {
    if (dbPath !== ":memory:") {
      const name = `${dbPath}.before-scene`;
      // a copy from an earlier migration stays: this database may be another one (restored)
      const backup = fs.existsSync(name) ? `${name}-${Date.now()}` : name;
      // under its name only once complete: an interrupted copy must not count as one
      const partial = `${name}.tmp`;
      fs.rmSync(partial, { force: true });
      this.db.prepare("VACUUM INTO ?").run(partial);
      fs.renameSync(partial, backup);
    }
    const columns = this.db.prepare("PRAGMA table_info(regions)").all() as { name: string }[];
    const old = ["deviceId", "segId", "allStrips", "allSegments"];
    this.db.transaction(() => {
      for (const { name } of columns)
        if (old.includes(name)) this.db.exec(`ALTER TABLE regions DROP COLUMN ${name};`);
    })();
  }

  /** A stored row, checked; a row that doesn't fit the schema is reported and left out. */
  private toRegion(row: RegionRow): StoredRegion | null {
    const placement = {
      id: row.id,
      songId: row.songId,
      startMs: row.startMs,
      endMs: row.endMs,
      layer: row.layer || undefined,
      groupId: row.groupId ?? undefined,
      stripGroup: row.stripGroup ?? undefined,
      hidden: row.hidden === 1 || undefined
    };
    let raw: unknown;
    try {
      raw = row.parentId
        ? { ...placement, parentId: row.parentId }
        : {
            ...placement,
            label: row.label,
            spread: row.spread ?? undefined,
            effect: JSON.parse(row.effect),
            automation: row.automation ? JSON.parse(row.automation) : undefined
          };
    } catch (error) {
      // damaged JSON in one row must not take the whole song's regions with it
      console.warn(`Region ${row.id} skipped: ${(error as Error).message}`);
      return null;
    }
    const parsed = StoredRegionSchema.safeParse(raw);
    if (parsed.success) return parsed.data;
    console.warn(`Region ${row.id} skipped: ${parsed.error.message}`);
    return null;
  }

  listRegions(songId: string): StoredRegion[] {
    const rows = this.db
      .prepare("SELECT * FROM regions WHERE songId = ? ORDER BY startMs")
      .all(songId) as RegionRow[];
    return rows.map((r) => this.toRegion(r)).filter((r): r is StoredRegion => !!r);
  }

  getRegion(id: string): StoredRegion | null {
    const row = this.db.prepare("SELECT * FROM regions WHERE id = ?").get(id) as
      RegionRow | undefined;
    return row ? this.toRegion(row) : null;
  }

  upsertRegion(region: RegionInput): StoredRegion {
    const stored = StoredRegionSchema.parse({ ...region, id: region.id ?? randomUUID() });
    const look =
      "parentId" in stored
        ? {
            label: "",
            effect: "null",
            spread: null,
            automation: null,
            parentId: stored.parentId
          }
        : {
            label: stored.label,
            effect: JSON.stringify(stored.effect),
            spread: stored.spread ?? null,
            automation: stored.automation
              ? JSON.stringify(roundAutomation(stored.automation))
              : null,
            parentId: null
          };
    this.db
      .prepare(
        `INSERT INTO regions (id, songId, label, startMs, endMs, layer, effect, spread, automation, parentId, groupId, stripGroup, hidden)
         VALUES (@id, @songId, @label, @startMs, @endMs, @layer, @effect, @spread, @automation, @parentId, @groupId, @stripGroup, @hidden)
         ON CONFLICT(id) DO UPDATE SET
           songId=@songId, label=@label, startMs=@startMs, endMs=@endMs,
           layer=@layer, effect=@effect, spread=@spread, automation=@automation,
           parentId=@parentId, groupId=@groupId, stripGroup=@stripGroup, hidden=@hidden`
      )
      .run({
        id: stored.id,
        songId: stored.songId,
        startMs: stored.startMs,
        endMs: stored.endMs,
        layer: stored.layer ?? 0,
        groupId: stored.groupId ?? null,
        stripGroup: stored.stripGroup ?? null,
        hidden: stored.hidden ? 1 : 0,
        ...look
      });
    return stored;
  }

  deleteRegion(id: string): void {
    this.db.prepare("DELETE FROM regions WHERE id = ?").run(id);
  }

  clearSong(songId: string): void {
    this.db.prepare("DELETE FROM regions WHERE songId = ?").run(songId);
  }

  replaceRegions(songId: string, regions: RegionInput[]): StoredRegion[] {
    // one transaction: an invalid region rolls the delete back (and one commit instead of many)
    return this.inTransaction(() => {
      this.clearSong(songId);
      return regions.map((region) => this.upsertRegion({ ...region, songId }));
    });
  }

  /**
   * Nested calls become savepoints (better-sqlite3). Immediate: one that reads before it
   * writes waits for another program's write instead of failing.
   */
  inTransaction<T>(fn: () => T): T {
    return this.db.transaction(fn).immediate();
  }

  /** SQLite's own counter of other connections' commits: reads no table. */
  changedOutside(): boolean {
    const last = this.dataVersion;
    this.dataVersion = this.db.pragma("data_version", { simple: true });
    return this.dataVersion !== last;
  }

  countRegionsBySong(): Record<string, number> {
    const rows = this.db
      .prepare("SELECT songId, COUNT(*) AS n FROM regions GROUP BY songId")
      .all() as { songId: string; n: number }[];
    return Object.fromEntries(rows.map((r) => [r.songId, r.n]));
  }

  listDevices(): WledDevice[] {
    const rows = this.db.prepare("SELECT * FROM devices ORDER BY name").all() as (Omit<
      WledDevice,
      "variation"
    > & { variation: string | null })[];
    return rows.map((r) => ({ ...r, variation: r.variation ? JSON.parse(r.variation) : null }));
  }

  upsertDevice(device: WledDeviceInput): WledDevice {
    const stored: WledDevice = { ...device, id: device.id ?? randomUUID() };
    this.db
      .prepare(
        `INSERT INTO devices (id, name, host, mac, latencyMs, idle, x, y, rotation, variation)
         VALUES (@id, @name, @host, @mac, @latencyMs, @idle, @x, @y, @rotation, @variation)
         ON CONFLICT(id) DO UPDATE SET
           name=@name, host=@host, mac=@mac, latencyMs=@latencyMs, idle=@idle,
           x=@x, y=@y, rotation=@rotation, variation=@variation`
      )
      .run({
        ...stored,
        mac: stored.mac ?? null,
        variation: stored.variation ? JSON.stringify(stored.variation) : null
      });
    return stored;
  }

  deleteDevice(id: string): void {
    this.db.prepare("DELETE FROM devices WHERE id = ?").run(id);
  }

  getSongSettings(songId: string): SongSettings | null {
    const row = this.db.prepare("SELECT data FROM song_settings WHERE songId = ?").get(songId) as
      { data: string } | undefined;
    return row ? (JSON.parse(row.data) as SongSettings) : null;
  }

  listSongSettings(): SongSettings[] {
    const rows = this.db.prepare("SELECT data FROM song_settings").all() as { data: string }[];
    return rows.map((r) => JSON.parse(r.data) as SongSettings);
  }

  saveSongSettings(settings: SongSettings): SongSettings {
    this.db
      .prepare("INSERT OR REPLACE INTO song_settings (songId, data) VALUES (?, ?)")
      .run(settings.songId, JSON.stringify(settings));
    return settings;
  }

  getAppData(key: string): unknown {
    const row = this.db.prepare("SELECT data FROM app_settings WHERE key = ?").get(key) as
      { data: string } | undefined;
    return row ? (JSON.parse(row.data) as unknown) : null;
  }

  saveAppData(key: string, data: unknown): void {
    this.db
      .prepare("INSERT OR REPLACE INTO app_settings (key, data) VALUES (?, ?)")
      .run(key, JSON.stringify(data));
  }

  listSongData(name: SongDataName): [string, unknown][] {
    // a saved entry gets a new, higher rowid (INSERT OR REPLACE)
    const rows = this.db
      .prepare(
        "SELECT key, data FROM app_settings WHERE key > ? AND key < ? AND data <> 'null' ORDER BY rowid"
      )
      .all(`${name}:`, `${name};`) as { key: string; data: string }[];
    return rows.map((r) => [r.key.slice(name.length + 1), JSON.parse(r.data) as unknown]);
  }
}
