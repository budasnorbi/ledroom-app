import sqlite3 from "@journeyapps/sqlcipher";
import { Injectable, OnModuleDestroy } from "@nestjs/common";
import { setting } from "../song-analysis/data-dir";
import { masterDbPath } from "./rekordbox-paths";
import { DjmdContent, DjmdContentSchema, SongsListSchema } from "./table.types";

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

export interface CueRow {
  Kind: number;
  InMsec: number;
  Comment: string | null;
}

/** A track with every tag a rekordbox XML import would overwrite (names resolved). */
export interface XmlTrackRow {
  ID: string;
  Title: string | null;
  Artist: string | null;
  Composer: string | null;
  Album: string | null;
  Genre: string | null;
  Label: string | null;
  Remixer: string | null;
  KeyName: string | null;
  FileType: number | null;
  FileSize: number | null;
  Length: number | null;
  DiscNo: number | null;
  TrackNo: number | null;
  ReleaseYear: number | null;
  /** BPM × 100. */
  BPM: number | null;
  StockDate: string | null;
  BitRate: number | null;
  SampleRate: number | null;
  Commnt: string | null;
  DJPlayCount: number | null;
  Rating: number | null;
  ColorID: string | null;
  Subtitle: string | null;
  FolderPath: string;
  AnalysisDataPath: string | null;
}

/** Any cue of a track (memory cues Kind 0, hot cues, loops), as stored. */
export interface FullCueRow {
  ContentID: string;
  Kind: number;
  InMsec: number;
  OutMsec: number | null;
  Color: number | null;
  ColorTableIndex: number | null;
  Comment: string | null;
}

export interface HotCueTimeRow {
  ContentID: string;
  Kind: number;
  InMsec: number;
}

/**
 * Read access to rekordbox's encrypted master.db. The connection stays open:
 * unlocking SQLCipher derives the key on purpose slowly (~130-300 ms), which every
 * query paid when each one opened the file anew. A query that fails drops the
 * connection, so the next one opens a fresh one (rekordbox may have swapped the file).
 */
@Injectable()
export class RekordboxRepository implements OnModuleDestroy {
  private databasePath = masterDbPath();
  private connection: Promise<sqlite3.Database> | null = null;
  /** Set on shutdown: no new connection opens after it. */
  private closed = false;

  private async openDB(): Promise<sqlite3.Database> {
    const key = rekordboxDbKey(); // before opening: a missing key leaves no file open
    const db = await new Promise<sqlite3.Database>((res, rej) => {
      const _db = new sqlite3DB.Database(this.databasePath, (error) => {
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

    return db;
  }

  /** The open connection, opened on first use. */
  private db(): Promise<sqlite3.Database> {
    if (this.closed) return Promise.reject(new Error("The rekordbox database is closed"));
    if (!this.connection) {
      this.connection = this.openDB().catch((error) => {
        this.connection = null;
        throw error;
      });
    }
    return this.connection;
  }

  /** After a failed query: close the connection, the next query reopens. */
  private reset(db: sqlite3.Database) {
    if (this.connection) {
      this.connection = null;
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
    this.connection = null;
    const db = await connection?.catch(() => null);
    if (db) await new Promise<void>((res) => db.close(() => res()));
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

  getLibraryRows() {
    return this.all<LibraryRow>(LIBRARY_SQL);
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
    return this.all<HotCueTimeRow>(
      `SELECT ContentID, Kind, InMsec FROM djmdCue
       WHERE rb_local_deleted = 0 AND Kind > 0 AND Kind <> 4 AND InMsec IS NOT NULL`
    );
  }

  /** These tracks with all their tags, for a rekordbox XML export. */
  getXmlTrackRows(ids: string[]) {
    if (!ids.length) return Promise.resolve([]);
    return this.all<XmlTrackRow>(
      `SELECT c.ID, c.Title, a.Name AS Artist, cp.Name AS Composer, al.Name AS Album,
              g.Name AS Genre, l.Name AS Label, r.Name AS Remixer, k.ScaleName AS KeyName,
              c.FileType, c.FileSize, c.Length, c.DiscNo, c.TrackNo, c.ReleaseYear, c.BPM,
              c.StockDate, c.BitRate, c.SampleRate, c.Commnt, c.DJPlayCount, c.Rating,
              c.ColorID, c.Subtitle, c.FolderPath, c.AnalysisDataPath
       FROM djmdContent c
       LEFT JOIN djmdArtist a ON a.ID = c.ArtistID
       LEFT JOIN djmdArtist cp ON cp.ID = c.ComposerID
       LEFT JOIN djmdArtist r ON r.ID = c.RemixerID
       LEFT JOIN djmdAlbum al ON al.ID = c.AlbumID
       LEFT JOIN djmdGenre g ON g.ID = c.GenreID
       LEFT JOIN djmdLabel l ON l.ID = c.LabelID
       LEFT JOIN djmdKey k ON k.ID = c.KeyID
       WHERE c.rb_local_deleted = 0 AND c.ID IN (${ids.map(() => "?").join(",")})`,
      ids
    );
  }

  /** Every cue of these tracks (memory cues, hot cues, loops). */
  getFullCueRows(ids: string[]) {
    if (!ids.length) return Promise.resolve([]);
    return this.all<FullCueRow>(
      `SELECT ContentID, Kind, InMsec, OutMsec, Color, ColorTableIndex, Comment FROM djmdCue
       WHERE rb_local_deleted = 0 AND InMsec IS NOT NULL
         AND ContentID IN (${ids.map(() => "?").join(",")})
       ORDER BY ContentID, InMsec`,
      ids
    );
  }

  async getSongsList() {
    const rows = await this.all<unknown>(SONGS_LIST_SQL);
    const result = SongsListSchema.safeParse(rows);
    if (!result.success) throw result.error;
    return result.data;
  }
}
