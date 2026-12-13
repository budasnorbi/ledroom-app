// The bits of node:sqlite (built into Electron's Node, no native build) this file uses.
interface SqliteStatement {
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}
interface SqliteDatabase {
  prepare(sql: string): SqliteStatement;
  exec(sql: string): void;
  close(): void;
}

type Row = Record<string, unknown>;

/** SQLite binds no Dates or booleans: store them as epoch ms and 0/1. */
function bindable(v: unknown): unknown {
  if (v instanceof Date) return v.getTime();
  if (typeof v === "boolean") return v ? 1 : 0;
  return v === undefined ? null : v;
}

/** Epoch ms or an SQLite text timestamp -> Date. */
function toDate(v: unknown): Date | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "number" || typeof v === "bigint") return new Date(Number(v));
  return new Date(
    String(v).replace(" ", "T") + (/[zZ]|[+-]\d\d:?\d\d$/.test(String(v)) ? "" : "Z")
  );
}

function mapRow<T>(row: Row, dates: readonly string[], bools: readonly string[] = []): T {
  const out: Row = { ...row };
  for (const k of dates) if (k in out) out[k] = toDate(out[k]);
  for (const k of bools) if (k in out) out[k] = !!out[k];
  return out as T;
}

export interface Seed {
  id: number;
  kind: string;
  artist: string | null;
  title: string | null;
  query: string;
  normKey: string;
  source: string;
  priority: number;
  listeners: number | null;
  active: boolean;
  similarFetched: boolean;
  lastSearchedAt: Date | null;
  nextSearchAt: Date;
  emptyStreak: number;
  hitCount: number;
  likes: number;
  skips: number;
  originalKey: string | null;
  keyCheckedAt: Date | null;
  createdAt: Date;
}

export interface Track {
  id: string;
  title: string;
  uploader: string;
  uploaderId: string;
  permalinkUrl: string;
  artworkUrl: string | null;
  genre: string | null;
  tags: string;
  durationMs: number;
  uploadedAt: Date;
  firstSeenAt: Date;
  type: string;
  remixer: string | null;
  camelotKey: string | null;
  downloadUrl: string;
  downloadSource: string;
  state: string;
  ratedAt: Date | null;
  plays: number;
  likes: number;
  reposts: number;
  comments: number;
  seedId: number | null;
}

export interface Run {
  id: number;
  startedAt: Date;
  finishedAt: Date | null;
  status: string;
  tracksAdded: number;
  error: string | null;
}

export interface AppState {
  id: number;
  clientId: string | null;
  clientIdFetchedAt: Date | null;
  backoffUntil: Date | null;
  chartsRefreshedAt: Date | null;
  historicBuiltAt: Date | null;
  settingsJson: string;
}

export interface HistoricCandidate {
  id: number;
  artist: string;
  title: string;
  normKey: string;
  peak: number;
  weeks: number;
  billboardScore: number;
  listeners: number | null;
  lookedUp: boolean;
}

export interface TasteWeight {
  kind: string;
  key: string;
  label: string;
  weight: number;
}

export interface RemovedSong {
  key: string;
  label: string;
  title: string;
  seedKey: string | null;
  trackIds: string;
  removedAt: Date;
}

export const toSeed = (r: Row): Seed =>
  mapRow(
    r,
    ["lastSearchedAt", "nextSearchAt", "createdAt", "keyCheckedAt"],
    ["active", "similarFetched"]
  );
export const toTrack = (r: Row): Track => mapRow(r, ["uploadedAt", "firstSeenAt", "ratedAt"]);
export const toTasteWeight = (r: Row): TasteWeight => r as unknown as TasteWeight;
export const toRun = (r: Row): Run => mapRow(r, ["startedAt", "finishedAt"]);
export const toAppState = (r: Row): AppState =>
  mapRow(r, ["clientIdFetchedAt", "backoffUntil", "chartsRefreshedAt", "historicBuiltAt"]);
export const toHistoric = (r: Row): HistoricCandidate => mapRow(r, [], ["lookedUp"]);
export const toRemovedSong = (r: Row): RemovedSong => mapRow(r, ["removedAt"]);

/**
 * `?, ?, ?` for an IN list (an empty list matches nothing). Not for NOT IN: an
 * empty list gives `NOT IN (NULL)`, which also matches nothing; check for empty first.
 */
export const placeholders = (n: number): string => (n ? Array(n).fill("?").join(", ") : "NULL");

// Dates are epoch ms (bindable), booleans 0/1.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS "Seed" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "kind" TEXT NOT NULL,
  "artist" TEXT,
  "title" TEXT,
  "query" TEXT NOT NULL,
  "normKey" TEXT NOT NULL UNIQUE,
  "source" TEXT NOT NULL,
  "priority" INTEGER NOT NULL DEFAULT 0,
  "listeners" INTEGER,
  "active" BOOLEAN NOT NULL DEFAULT 1,
  "similarFetched" BOOLEAN NOT NULL DEFAULT 0,
  "lastSearchedAt" DATETIME,
  "nextSearchAt" DATETIME NOT NULL,
  "emptyStreak" INTEGER NOT NULL DEFAULT 0,
  "hitCount" INTEGER NOT NULL DEFAULT 0,
  "likes" INTEGER NOT NULL DEFAULT 0,
  "skips" INTEGER NOT NULL DEFAULT 0,
  "originalKey" TEXT,
  "keyCheckedAt" DATETIME,
  "createdAt" DATETIME NOT NULL
);
CREATE INDEX IF NOT EXISTS "Seed_active_nextSearchAt_idx" ON "Seed"("active", "nextSearchAt");

CREATE TABLE IF NOT EXISTS "HistoricCandidate" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "artist" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "normKey" TEXT NOT NULL UNIQUE,
  "peak" INTEGER NOT NULL,
  "weeks" INTEGER NOT NULL,
  "billboardScore" INTEGER NOT NULL,
  "listeners" INTEGER,
  "lookedUp" BOOLEAN NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS "Track" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "title" TEXT NOT NULL,
  "uploader" TEXT NOT NULL,
  "uploaderId" TEXT NOT NULL,
  "permalinkUrl" TEXT NOT NULL,
  "artworkUrl" TEXT,
  "genre" TEXT,
  "tags" TEXT NOT NULL DEFAULT '',
  "durationMs" INTEGER NOT NULL,
  "uploadedAt" DATETIME NOT NULL,
  "firstSeenAt" DATETIME NOT NULL,
  "type" TEXT NOT NULL,
  "remixer" TEXT,
  "camelotKey" TEXT,
  "downloadUrl" TEXT NOT NULL,
  "downloadSource" TEXT NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'new',
  "ratedAt" DATETIME,
  "plays" INTEGER NOT NULL DEFAULT 0,
  "likes" INTEGER NOT NULL DEFAULT 0,
  "reposts" INTEGER NOT NULL DEFAULT 0,
  "comments" INTEGER NOT NULL DEFAULT 0,
  "seedId" INTEGER REFERENCES "Seed" ("id") ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS "Track_state_plays_idx" ON "Track"("state", "plays");

CREATE TABLE IF NOT EXISTS "TasteWeight" (
  "kind" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "weight" REAL NOT NULL DEFAULT 0,
  PRIMARY KEY ("kind", "key")
);

CREATE TABLE IF NOT EXISTS "Run" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "startedAt" DATETIME NOT NULL,
  "finishedAt" DATETIME,
  "status" TEXT NOT NULL DEFAULT 'running',
  "tracksAdded" INTEGER NOT NULL DEFAULT 0,
  "error" TEXT
);

CREATE TABLE IF NOT EXISTS "DailyUsage" (
  "date" TEXT NOT NULL PRIMARY KEY,
  "requests" INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS "AppState" (
  "id" INTEGER NOT NULL PRIMARY KEY DEFAULT 1,
  "clientId" TEXT,
  "clientIdFetchedAt" DATETIME,
  "backoffUntil" DATETIME,
  "chartsRefreshedAt" DATETIME,
  "historicBuiltAt" DATETIME,
  "settingsJson" TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS "RemovedSong" (
  "key" TEXT NOT NULL PRIMARY KEY,
  "label" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "seedKey" TEXT,
  "trackIds" TEXT NOT NULL DEFAULT '',
  "removedAt" DATETIME NOT NULL
);
`;

/** The Remix Digest SQLite database (node:sqlite, synchronous). */
export class DigestDb {
  private depth = 0;

  private constructor(private readonly db: SqliteDatabase) {}

  /** Opens the database, creating its tables on first use. */
  static open(file: string): DigestDb {
    // getBuiltinModule: the bundler can't mistake it for a package to bundle
    const { DatabaseSync } = process.getBuiltinModule(
      "node:sqlite"
    ) as typeof import("node:sqlite");
    const db = new DatabaseSync(file);
    db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
    db.exec(SCHEMA);
    return new DigestDb(db);
  }

  /**
   * Stand-in when the database can't open (file locked or corrupt, no node:sqlite):
   * every query throws with the reason, so the page shows it while the rest of LEDroom keeps working.
   */
  static unavailable(reason: string): DigestDb {
    const fail = (): never => {
      throw new Error(`Remix Digest database unavailable: ${reason}`);
    };
    return new DigestDb({
      prepare: fail,
      exec: fail,
      close: () => undefined
    });
  }

  all<T = Row>(sql: string, ...params: unknown[]): T[] {
    return this.db.prepare(sql).all(...params.map(bindable)) as T[];
  }

  get<T = Row>(sql: string, ...params: unknown[]): T | undefined {
    return this.db.prepare(sql).get(...params.map(bindable)) as T | undefined;
  }

  run(sql: string, ...params: unknown[]): { changes: number; lastInsertRowid: number } {
    const r = this.db.prepare(sql).run(...params.map(bindable));
    return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
  }

  /** Runs `fn` in one transaction (nested calls become savepoints); rolls back if it throws. */
  tx<T>(fn: () => T): T {
    const sp = `sp${this.depth++}`;
    this.db.exec(`SAVEPOINT ${sp}`);
    try {
      const out = fn();
      this.db.exec(`RELEASE ${sp}`);
      return out;
    } catch (e) {
      this.db.exec(`ROLLBACK TO ${sp}; RELEASE ${sp}`);
      throw e;
    } finally {
      this.depth--;
    }
  }

  close(): void {
    this.db.close();
  }
}
