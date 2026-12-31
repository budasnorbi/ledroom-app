import sqlite3 from "@journeyapps/sqlcipher";
import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { setting } from "../song-analysis/data-dir";
import { masterDbPath } from "./rekordbox-paths";
import { DjmdContent, DjmdContentSchema, SongListItem, SongListItemSchema } from "./table.types";

const sqlite3DB = sqlite3.verbose();

const KEY_SETTING = "MAIN_VITE_REKORDBOX_DB_DECRYPT_KEY";

/**
 * The key from the repo's .env at build time (a `define` in electron.vite.config.ts),
 * so an installed app needs no .env of its own. Not defined outside the build (tests).
 */
const BUILT_IN_KEY: string | undefined =
  typeof __REKORDBOX_DB_KEY__ === "string" && __REKORDBOX_DB_KEY__
    ? __REKORDBOX_DB_KEY__
    : undefined;

/**
 * master.db's SQLCipher key: the environment or a .env at run time (repo while
 * developing, app data folder once installed) wins, else the one built in. It goes
 * into a PRAGMA, which takes no bound parameters, so only a 64-digit hex key passes.
 */
export function rekordboxDbKey(builtIn: string | undefined = BUILT_IN_KEY): string {
  const key = (setting(KEY_SETTING) ?? builtIn)?.trim();
  if (!key) throw new Error(`${KEY_SETTING} is not set (.env when building or running)`);
  if (!/^[0-9a-f]{64}$/i.test(key)) throw new Error(`${KEY_SETTING} is not a 64-digit hex key`);
  return key;
}

/**
 * Tracks with a file on disk: "/..." (macOS, UNC) or "D:/..." (Windows). Streaming
 * tracks (rekordbox's Spotify etc., "spotify:track:...") have no file to play or
 * analyse, and rekordbox stores their titles encrypted ("$A7:v1:...").
 */
const LOCAL_FILE = `(c.FolderPath LIKE '/%' OR c.FolderPath GLOB '[A-Za-z]:[/\\]*')`;

/**
 * The library for the song pickers: every track still in the collection (rekordbox
 * keeps removed tracks as rows marked deleted) with its artist's name.
 */
export const SONGS_LIST_SQL = `
  SELECT c.ID, c.Title, c.ImagePath, a.Name AS Artist
  FROM djmdContent c
  LEFT JOIN djmdArtist a ON a.ID = c.ArtistID
  WHERE c.rb_local_deleted = 0 AND ${LOCAL_FILE}`;

/** Every collection track with what the set builder mixes by (names resolved). */
export const LIBRARY_SQL = `
  SELECT c.ID, c.Title, a.Name AS Artist, g.Name AS Genre, c.BPM, k.ScaleName AS KeyName,
         c.Commnt, l.Name AS Label, c.Length, c.Rating, c.FolderPath, c.ImagePath
  FROM djmdContent c
  LEFT JOIN djmdArtist a ON a.ID = c.ArtistID
  LEFT JOIN djmdGenre g ON g.ID = c.GenreID
  LEFT JOIN djmdLabel l ON l.ID = c.LabelID
  LEFT JOIN djmdKey k ON k.ID = c.KeyID
  WHERE c.rb_local_deleted = 0 AND ${LOCAL_FILE}`;

export interface LibraryRow {
  ID: string;
  Title: string | null;
  Artist: string | null;
  Genre: string | null;
  /** BPM × 100, as rekordbox stores it. */
  BPM: number | null;
  KeyName: string | null;
  Commnt: string | null;
  /** The record label tag; some libraries carry the MIK energy here ("Energy 7"). */
  Label: string | null;
  Length: number | null;
  Rating: number | null;
  FolderPath: string;
  ImagePath: string | null;
}

export interface PlaylistMemberRow {
  Name: string;
  ContentID: string;
}

export interface PlaylistTrackRow {
  ID: string;
  Name: string;
  ContentID: string;
}

export interface CueRow {
  Kind: number;
  InMsec: number;
  Comment: string | null;
}

export interface HotCueTimeRow {
  ContentID: string;
  Kind: number;
  InMsec: number;
}

/** Rows worked on before the app gets a turn. */
const BATCH = 250;

/**
 * `items.map(fn)` for a whole library, in parts: thousands of rows at once would stop the lights,
 * which run in the same process.
 */
export async function mapInBatches<T, R>(items: readonly T[], fn: (item: T) => R): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += BATCH) {
    if (i) await new Promise((resolve) => setImmediate(resolve));
    for (const item of items.slice(i, i + BATCH)) out.push(fn(item));
  }
  return out;
}

/** Opens master.db and unlocks it; rejects (nothing left open) on a missing key or a bad file. */
export async function openMasterDb(file: string): Promise<sqlite3.Database> {
  const key = rekordboxDbKey(); // before opening: a missing key leaves no file open
  const db = await new Promise<sqlite3.Database>((res, rej) => {
    // OPEN_READWRITE without OPEN_CREATE: a wrong folder must not leave an empty master.db behind
    const _db = new sqlite3DB.Database(file, sqlite3DB.OPEN_READWRITE, (error) => {
      if (error) rej(error);
      else res(_db);
    });
  });

  await new Promise<void>((res, rej) => {
    db.exec(`PRAGMA cipher_compatibility = 4; PRAGMA key = '${key}';`, (error) => {
      if (!error) return res();
      db.close(); // not handed out: closed here, or the file stays open
      rej(error);
    });
  });

  // one query at a time: the end of one would hold the main thread (the lights) until another
  // still running in its own thread lets go of the connection
  db.serialize();
  return db;
}

/**
 * Throws unless `file` is a master.db the key unlocks (the setup card's check):
 * SQLCipher only notices a wrong key at the first read.
 */
export async function checkMasterDb(file: string): Promise<void> {
  const db = await openMasterDb(file);
  try {
    await new Promise<void>((res, rej) =>
      db.get("SELECT count(*) FROM djmdContent", (error) => (error ? rej(error) : res()))
    );
  } finally {
    await new Promise<void>((res) => db.close(() => res()));
  }
}

/**
 * Read access to rekordbox's encrypted master.db. The connection stays open:
 * unlocking SQLCipher derives the key on purpose slowly (~130-300 ms), which every
 * query paid when each one opened the file anew. A query that fails drops the
 * connection, so the next one opens a fresh one (rekordbox may have swapped the file).
 */
@Injectable()
export class RekordboxRepository implements OnModuleDestroy {
  private readonly logger = new Logger(RekordboxRepository.name);
  private connection: Promise<sqlite3.Database> | null = null;
  /** The database `connection` opened: a query on an older one must not close it. */
  private current: sqlite3.Database | null = null;
  /** Set on shutdown: no new connection opens after it. */
  private closed = false;
  /** Work under way on connections of its own (withOwnConnection): closing waits for it. */
  private readonly own = new Set<Promise<unknown>>();

  // the folder can change in Settings while the app runs: read on every open
  private openDB(): Promise<sqlite3.Database> {
    return openMasterDb(masterDbPath());
  }

  /** After the rekordbox folder changed: the next query opens the new master.db. */
  async reopen(): Promise<void> {
    const connection = this.connection;
    this.connection = this.current = null;
    const db = await connection?.catch(() => null);
    if (db) await new Promise<void>((res) => db.close(() => res()));
  }

  /** The open connection, opened on first use. */
  private db(): Promise<sqlite3.Database> {
    if (this.closed) return Promise.reject(new Error("The rekordbox database is closed"));
    if (!this.connection) {
      const connection = this.openDB().then(
        (db) => {
          if (this.connection === connection) this.current = db;
          return db;
        },
        (error) => {
          if (this.connection === connection) this.connection = null;
          throw error;
        }
      );
      this.connection = connection;
    }
    return this.connection;
  }

  /** After a failed query: close the connection, the next query reopens. */
  private reset(db: sqlite3.Database) {
    if (this.current === db) {
      this.connection = this.current = null;
      db.close();
    }
  }

  /**
   * Closes the connection and waits for it: SQLCipher closes only once the queries
   * still running are done (e.g. the library read at start). A query or close that
   * finished after the app's shutdown would call back into a torn-down Node and
   * abort the process ("FATAL ERROR: Error::ThrowAsJavaScriptException napi_throw").
   */
  async onModuleDestroy() {
    this.closed = true;
    const connection = this.connection;
    this.connection = this.current = null;
    const db = await connection?.catch(() => null);
    if (db) await new Promise<void>((res) => db.close(() => res()));
    await Promise.allSettled(this.own);
  }

  /**
   * Runs `fn` on a connection of its own, closed after: for writes (the playlist
   * sync), which must not share a transaction with the reads running meanwhile.
   */
  async withOwnConnection<T>(fn: (db: sqlite3.Database) => Promise<T>): Promise<T> {
    if (this.closed) throw new Error("The rekordbox database is closed");
    const run = async () => {
      const db = await this.openDB();
      try {
        return await fn(db);
      } finally {
        await new Promise<void>((res) => db.close(() => res()));
      }
    };
    const work = run();
    this.own.add(work);
    try {
      return await work;
    } finally {
      this.own.delete(work);
    }
  }

  async getSong(id: DjmdContent["ID"]) {
    const db = await this.db();
    return new Promise<DjmdContent | null>((res, rej) => {
      db.get(`SELECT * FROM djmdContent WHERE ID = ?`, [id], (err, row) => {
        if (err) {
          this.reset(db);
          rej(err);
        } else if (row) {
          const result = DjmdContentSchema.safeParse(row);
          if (result.success) {
            res(result.data);
          } else {
            rej(result.error);
          }
        } else {
          res(null);
        }
      });
    });
  }

  private async all<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    const db = await this.db();
    return new Promise<T[]>((res, rej) => {
      db.all(sql, params, (err, rows) => {
        if (err) {
          this.reset(db);
          rej(err);
        } else res(rows as T[]);
      });
    });
  }

  /**
   * All rows of a query over the whole library. The driver would build them on the main thread in
   * one go, so SQLite writes them as JSON lines in its own thread, read here in batches.
   */
  private async allOfLibrary<T>(sql: string, columns: (keyof T & string)[]): Promise<T[]> {
    const fields = columns.map((c) => `'${c}', ${c}`).join(", ");
    try {
      const [{ lines }] = await this.all<{ lines: string | null }>(
        `SELECT group_concat(json_object(${fields}), char(10)) AS lines FROM (${sql})`
      );
      return await mapInBatches(lines ? lines.split("\n") : [], (line) => JSON.parse(line) as T);
    } catch (error) {
      // a value JSON can't hold (a BLOB) in one row must not cost the whole library
      const rows = await this.all<T>(sql);
      this.logger.warn(`Read the library the slow way: ${(error as Error).message}`);
      return rows;
    }
  }

  getLibraryRows() {
    return this.allOfLibrary<LibraryRow>(LIBRARY_SQL, [
      "ID",
      "Title",
      "Artist",
      "Genre",
      "BPM",
      "KeyName",
      "Commnt",
      "Label",
      "Length",
      "Rating",
      "FolderPath",
      "ImagePath"
    ]);
  }

  /** IDs of the collection tracks rekordbox has analysed (beat grid and phrases written). */
  async getAnalysedIds(): Promise<string[]> {
    const rows = await this.all<{ ID: string }>(
      `SELECT c.ID FROM djmdContent c
       WHERE c.rb_local_deleted = 0 AND ${LOCAL_FILE} AND COALESCE(c.AnalysisDataPath, '') <> ''`
    );
    return rows.map((r) => String(r.ID));
  }

  /** Tracks of the playlists with these names (ignoring case), wherever they are in the tree. */
  getPlaylistMembers(names: string[]) {
    if (!names.length) return Promise.resolve([]);
    return this.all<PlaylistMemberRow>(
      `SELECT p.Name, sp.ContentID
       FROM djmdPlaylist p
       JOIN djmdSongPlaylist sp ON sp.PlaylistID = p.ID AND sp.rb_local_deleted = 0
       WHERE p.rb_local_deleted = 0 AND lower(p.Name) IN (${names.map(() => "?").join(",")})`,
      names.map((n) => n.toLowerCase())
    );
  }

  /**
   * Every plain playlist's tracks in playlist order (folders and smart playlists left
   * out), named "Folder / Playlist" when it sits in a folder.
   */
  getPlaylistTrackRows() {
    return this.allOfLibrary<PlaylistTrackRow>(
      `SELECT p.ID, CASE WHEN f.Name IS NULL THEN p.Name ELSE f.Name || ' / ' || p.Name END AS Name,
              sp.ContentID
       FROM djmdPlaylist p
       LEFT JOIN djmdPlaylist f ON f.ID = p.ParentID AND f.rb_local_deleted = 0
       JOIN djmdSongPlaylist sp ON sp.PlaylistID = p.ID AND sp.rb_local_deleted = 0
       WHERE p.Attribute = 0 AND p.rb_local_deleted = 0
       ORDER BY Name COLLATE NOCASE, p.ID, sp.TrackNo`,
      ["ID", "Name", "ContentID"]
    );
  }

  /** The hot cues of a track (memory cues, Kind 0, and rekordbox 7 Active Loops, Kind 4, left out). */
  getCueRows(contentId: string) {
    return this.all<CueRow>(
      `SELECT Kind, InMsec, Comment FROM djmdCue
       WHERE ContentID = ? AND rb_local_deleted = 0 AND Kind > 0 AND Kind <> 4 AND InMsec IS NOT NULL
       ORDER BY Kind`,
      [contentId]
    );
  }

  /** The hot cues of every track at once (Kind and time only), e.g. for set lengths. */
  getAllHotCueRows() {
    return this.allOfLibrary<HotCueTimeRow>(
      `SELECT ContentID, Kind, InMsec FROM djmdCue
       WHERE rb_local_deleted = 0 AND Kind > 0 AND Kind <> 4 AND InMsec IS NOT NULL`,
      ["ContentID", "Kind", "InMsec"]
    );
  }

  async getSongsList() {
    const rows = await this.allOfLibrary<SongListItem>(SONGS_LIST_SQL, [
      "ID",
      "Title",
      "ImagePath",
      "Artist"
    ]);
    return mapInBatches(rows, (row) => SongListItemSchema.parse(row));
  }
}
