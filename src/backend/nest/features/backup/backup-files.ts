import sqlite3 from "@journeyapps/sqlcipher";
import fs from "fs";
import path from "path";
import { z } from "zod";

/** LEDroom's own databases: shows, strips and settings, and the DJ sets. */
export const SHOWS_DB = "ledroom-timeline.db";
export const SETS_DB = "ledroom-sets.db";
/** appData: the NAS sync's settings (nas-sync.service.ts). */
export const NAS_SYNC_KEY = "nasSync";

/** The newest copies always kept, and the days whose last copy is kept besides. */
const KEEP_NEWEST = 5;
const KEEP_DAYS = 14;

const PARTIAL = "partial";
const REPLACED = "replaced";
/** What a restore under way has replaced so far: one cut off is taken back before it runs again. */
const REPLACING = "replacing";
const PENDING = "restore.json";
const NAME = /^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/;

const InfoSchema = z.object({ songs: z.number(), sets: z.number() });
const PendingSchema = z.object({
  name: z.string().regex(NAME),
  sets: z.boolean(),
  shows: z.boolean()
});

export interface Backup {
  /** Its folder, named after when it was made. */
  name: string;
  /** When it was made (ms since 1970). */
  at: number;
  /** Songs with a show, and DJ sets, in it. */
  songs: number;
  sets: number;
}

/** The parts of better-sqlite3 used here (native: it may be missing, see timeline.sqlite.ts). */
interface Db {
  backup(
    file: string,
    options: { progress(state: { remainingPages: number }): number }
  ): Promise<unknown>;
  pragma(source: string, options?: { simple: boolean }): unknown;
  prepare(sql: string): {
    get(...values: unknown[]): unknown;
    all(): unknown[];
    run(...values: unknown[]): unknown;
  };
  close(): void;
}
type DbConstructor = new (
  file: string,
  options?: { readonly?: boolean; fileMustExist?: boolean }
) => Db;

export const backupsDir = (userData: string) => path.join(userData, "backups");

const timeOf = (name: string) => Date.parse(name.replace(NAME, "$1T$2:$3:$4.$5Z"));

/** The complete backups, newest first. */
export function listBackups(userData: string): Backup[] {
  const root = backupsDir(userData);
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root)
    .filter((name) => NAME.test(name))
    .sort()
    .reverse()
    .flatMap((name) => {
      try {
        const info = InfoSchema.parse(
          JSON.parse(fs.readFileSync(path.join(root, name, "info.json"), "utf8"))
        );
        return [{ name, at: timeOf(name), ...info }];
      } catch {
        return []; // not one of ours, or damaged
      }
    });
}

/** Which of the backups (newest first) stay: the newest few, and the last one of each recent day. */
export function toKeep<T extends { at: number }>(backups: T[]): T[] {
  const days = new Set<string>();
  return backups.filter(({ at }, i) => {
    const day = new Date(at).toDateString();
    const lastOfDay = !days.has(day) && days.size < KEEP_DAYS;
    if (lastOfDay) days.add(day);
    return i < KEEP_NEWEST || lastOfDay;
  });
}

/** Compared this much at a time: a big database whole would fill the memory and hold up the lights. */
const COMPARE_BYTES = 1024 * 1024;

/** Whether two files hold the same, or are both missing. */
async function sameFile(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([a, b].map((f) => fs.promises.open(f).catch(() => null)));
  try {
    if (!x || !y) return x === y;
    const { size } = await x.stat();
    if ((await y.stat()).size !== size) return false;
    const [p, q] = [Buffer.alloc(COMPARE_BYTES), Buffer.alloc(COMPARE_BYTES)];
    for (let at = 0; at < size; at += COMPARE_BYTES) {
      const [m, n] = await Promise.all([
        x.read(p, 0, COMPARE_BYTES, at),
        y.read(q, 0, COMPARE_BYTES, at)
      ]);
      if (!p.subarray(0, m.bytesRead).equals(q.subarray(0, n.bytesRead))) return false;
    }
    return true;
  } finally {
    await x?.close();
    await y?.close();
  }
}

/** Pages copied before the app gets a turn. */
const COPY_PAGES = 100;

/**
 * How many pages to copy next. The last ones wait until the others are on the disk: finishing the
 * copy waits for that on the main thread, which would stop the lights for a big database.
 */
function flushedBeforeEnd(copy: string): (state: { remainingPages: number }) => number {
  let flushed = false;
  let flushing: Promise<void> | null = null;
  const flush = async () => {
    const file = await fs.promises.open(copy, "r+");
    await file.sync().finally(() => file.close());
  };
  return ({ remainingPages }) => {
    if (flushed || remainingPages > COPY_PAGES) return COPY_PAGES;
    // failed: the copy's own end finds out
    flushing ??= flush()
      .catch(() => undefined)
      .then(() => void (flushed = true));
    return 0;
  };
}

/**
 * Checks a copied database and counts what is in it (`count`: a query of one number `n`). With the
 * rekordbox driver, which works in its own thread: better-sqlite3 would stop the lights for it.
 */
async function checkCopy(file: string, count: string): Promise<number> {
  const db = await new Promise<sqlite3.Database>((res, rej) => {
    const opened = new sqlite3.Database(file, sqlite3.OPEN_READONLY, (error) =>
      error ? rej(error) : res(opened)
    );
  });
  const get = <T>(sql: string) =>
    new Promise<T>((res, rej) => db.get(sql, (error, row) => (error ? rej(error) : res(row as T))));
  try {
    const { quick_check: check } = await get<{ quick_check: string }>("PRAGMA quick_check");
    if (check !== "ok") throw new Error(`${path.basename(file)} is damaged: ${check}`);
    return (await get<{ n: number }>(count)).n;
  } finally {
    await new Promise<void>((res) => db.close(() => res()));
  }
}

/**
 * Copies the databases into a new backup (also while they are in use), checks the copies and
 * drops the old backups, never the one named `keep`. Nothing is kept when nothing changed since
 * the newest one.
 */
export async function createBackup(userData: string, keep?: string): Promise<void> {
  try {
    await copyDatabases(userData, keep);
  } finally {
    // a failed copy too: left behind on a full disk, no show could be saved any more
    await fs.promises
      .rm(path.join(backupsDir(userData), PARTIAL), { recursive: true, force: true })
      .catch(() => undefined);
  }
}

async function copyDatabases(userData: string, keep?: string): Promise<void> {
  const Database = require("better-sqlite3") as DbConstructor;
  const root = backupsDir(userData);
  // under its name only once complete: an interrupted copy must not count as a backup
  const partial = path.join(root, PARTIAL);
  await fs.promises.rm(partial, { recursive: true, force: true });
  await fs.promises.mkdir(partial, { recursive: true });

  const counts = { songs: 0, sets: 0 };
  const files = [SHOWS_DB, SETS_DB].filter((f) => fs.existsSync(path.join(userData, f)));
  if (!files.length) return;
  for (const file of files) {
    const copy = path.join(partial, file);
    const source = new Database(path.join(userData, file), { readonly: true, fileMustExist: true });
    try {
      await source.backup(copy, { progress: flushedBeforeEnd(copy) });
    } finally {
      source.close();
    }
    const db = new Database(copy);
    try {
      db.pragma("journal_mode = DELETE"); // one plain file, no -wal next to it
    } finally {
      db.close();
    }
  }

  const [newest] = listBackups(userData);
  if (newest) {
    const same = await Promise.all(
      [SHOWS_DB, SETS_DB].map((f) =>
        sameFile(path.join(partial, f), path.join(root, newest.name, f))
      )
    );
    if (same.every(Boolean)) return;
  }
  for (const file of files) {
    const copy = path.join(partial, file);
    if (file === SHOWS_DB)
      counts.songs = await checkCopy(copy, "SELECT COUNT(DISTINCT songId) AS n FROM regions");
    else counts.sets = await checkCopy(copy, "SELECT COUNT(*) AS n FROM sets");
  }

  await fs.promises.writeFile(path.join(partial, "info.json"), JSON.stringify(counts));
  const name = new Date().toISOString().replace(/[:.]/g, "-");
  await fs.promises.rename(partial, path.join(root, name));

  const backups = listBackups(userData);
  const kept = new Set(toKeep(backups));
  for (const old of backups)
    // nor the one just made: with the clock set back it is not among the newest
    if (!kept.has(old) && old.name !== keep && old.name !== name)
      await fs.promises.rm(path.join(root, old.name), { recursive: true, force: true });
}

/**
 * What to do about a database that did not open at start: a backup only helps a damaged one, one
 * that is in use or cannot be written is as good as before.
 */
export function startProblem(message: string): { damaged: "sets" | "shows" | null; help: string } {
  const [, which, reason] =
    /^Cannot open the (set|show) database .*?\.db: (.*)/s.exec(message) ?? [];
  if (!which) return { damaged: null, help: "" };
  const help = /locked|busy/i.test(reason)
    ? "Another program is using LEDroom's data. Close it (or restart the computer), then open LEDroom again."
    : /disk is full/i.test(reason)
      ? "The disk is full. Free some space, then open LEDroom again."
      : /readonly|unable to open|does not exist/i.test(reason)
        ? "LEDroom cannot write to its data folder. Check that its drive is connected and not write-protected, then open LEDroom again."
        : "";
  return { damaged: help ? null : which === "set" ? "sets" : "shows", help };
}

/**
 * The newest backup with what an empty or missing database held (a power cut can leave one empty,
 * and it would open as a new one without a word), and which of the two are to be put back.
 */
export function lostData(
  userData: string
): { backup: Backup; sets: boolean; shows: boolean } | null {
  const isEmpty = (file: string) =>
    !fs.statSync(path.join(userData, file), { throwIfNoEntry: false })?.size;
  const [shows, sets] = [isEmpty(SHOWS_DB), isEmpty(SETS_DB)];
  const backup = listBackups(userData).find((b) => (shows && b.songs) || (sets && b.sets));
  return backup
    ? { backup, sets: sets && backup.sets > 0, shows: shows && backup.songs > 0 }
    : null;
}

/**
 * Has the next start put this backup back (applyRestore): the databases are in use until then.
 * `shows` false: the DJ sets alone.
 */
export function requestRestore(userData: string, name: string, sets: boolean, shows = true): void {
  if (!listBackups(userData).some((b) => b.name === name)) throw new Error("No such backup");
  fs.writeFileSync(path.join(backupsDir(userData), PENDING), JSON.stringify({ name, sets, shows }));
}

/**
 * What LEDroom knows about the playlists it synced stays as it is now, as they do not go back in
 * time with the restored databases (`file`.restoring): with the backup's, the next sync would take
 * a set's older playlist for an edit made in rekordbox and undo the restore, and make a second
 * Navidrome playlist of every newer set. The rekordbox playlists of sets newer than the backup
 * are to be removed there, like those of deleted sets.
 */
function keepSyncState(userData: string, file: string): void {
  const Database = require("better-sqlite3") as DbConstructor;
  const opened: Db[] = [];
  const open = (name: string, readonly: boolean) => {
    const db = new Database(path.join(userData, name), { readonly, fileMustExist: true });
    opened.push(db);
    return db;
  };
  try {
    const restored = open(`${file}.restoring`, false);
    // else the NAS would put back at once what the restore is to undo: the DJ connects again
    if (file === SHOWS_DB)
      restored
        .prepare("UPDATE app_settings SET data = json_remove(data, '$.hubId') WHERE key = ?")
        .run(NAS_SYNC_KEY);
    const now = open(file, true);
    if (file === SHOWS_DB) {
      const row = now
        .prepare("SELECT data FROM app_settings WHERE key = 'navidromeServers'")
        .get() as { data: string } | undefined;
      if (row)
        restored
          .prepare("INSERT OR REPLACE INTO app_settings (key, data) VALUES ('navidromeServers', ?)")
          .run(row.data);
    } else {
      const sets = now
        .prepare("SELECT id, rekordboxPlaylistId, rekordboxTracks FROM sets")
        .all() as { id: string; rekordboxPlaylistId: string | null; rekordboxTracks: string }[];
      const keep = restored.prepare(
        "UPDATE sets SET rekordboxPlaylistId = ?, rekordboxTracks = ? WHERE id = ?"
      );
      for (const s of sets) keep.run(s.rekordboxPlaylistId, s.rekordboxTracks, s.id);
      // a set deleted since the backup gets a new playlist: its old one is still to be removed
      // from rekordbox, or gone, and must not be read back into the set
      const removed = now.prepare("SELECT id FROM removed_playlists").all() as { id: string }[];
      const remove = restored.prepare("INSERT OR IGNORE INTO removed_playlists (id) VALUES (?)");
      const unlink = restored.prepare(
        "UPDATE sets SET rekordboxPlaylistId = NULL WHERE rekordboxPlaylistId = ?"
      );
      for (const { id } of removed) {
        remove.run(id);
        unlink.run(id);
      }
      const kept = new Set(
        (restored.prepare("SELECT id FROM sets").all() as { id: string }[]).map((s) => s.id)
      );
      for (const s of sets)
        if (s.rekordboxPlaylistId && !kept.has(s.id)) {
          remove.run(s.rekordboxPlaylistId);
          // of a set in the backup too, when the sets were taken over from rekordbox since
          unlink.run(s.rekordboxPlaylistId);
        }
      // the library these playlists are in, and that they are this app's: not taken over again
      const meta = now.prepare("SELECT key, value FROM meta").all() as Record<string, string>[];
      // those a deleted set had in another library
      const nowSets = new Set(sets.map((s) => s.id));
      const earlier = JSON.parse(
        meta.find((m) => m.key === "earlierPlaylists")?.value ?? "{}"
      ) as Record<string, string>;
      for (const [id, set] of Object.entries(earlier))
        if (!nowSets.has(set)) {
          remove.run(id);
          unlink.run(id);
        }
      const keepMeta = restored.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)");
      const libraryOf = (db: Db) =>
        (
          db.prepare("SELECT value FROM meta WHERE key = 'library'").get() as
            { value: string } | undefined
        )?.value;
      const from = libraryOf(restored);
      for (const { key, value } of meta) keepMeta.run(key, value);
      // tracks from another library than the present one: missing here, not deleted from it
      if (from && from !== libraryOf(restored))
        restored
          .prepare("UPDATE sets SET rekordboxTracks = '[]' WHERE rekordboxPlaylistId IS NULL")
          .run();
    }
  } catch {
    // the present database cannot be read (why it is replaced), or is of an older version
  } finally {
    for (const db of opened) db.close();
  }
}

/**
 * Puts back the backup asked for with requestRestore, if any. Only before the databases are
 * opened. The replaced ones go to backups/replaced. All or nothing: when a file cannot be
 * replaced, the ones before it are put back and the error is thrown.
 */
export function applyRestore(userData: string): void {
  const root = backupsDir(userData);
  const pending = path.join(root, PENDING);
  const [replaced, replacing] = [path.join(root, REPLACED), path.join(root, REPLACING)];
  const keepReplaced = () => {
    fs.rmSync(replaced, { recursive: true, force: true });
    fs.renameSync(replacing, replaced);
  };
  if (!fs.existsSync(pending)) {
    if (fs.existsSync(replacing)) keepReplaced(); // cut off right at its end
    return;
  }
  const moved: [from: string, to: string][] = [];
  const move = (from: string, to: string) => {
    if (!fs.existsSync(from)) return;
    fs.renameSync(from, to);
    moved.push([from, to]);
  };
  try {
    if (fs.existsSync(replacing))
      for (const f of fs.readdirSync(replacing))
        fs.renameSync(path.join(replacing, f), path.join(userData, f));
    const { name, sets, shows } = PendingSchema.parse(JSON.parse(fs.readFileSync(pending, "utf8")));
    const files = [...(shows ? [SHOWS_DB] : []), ...(sets ? [SETS_DB] : [])].filter((f) =>
      fs.existsSync(path.join(root, name, f))
    );
    // copied first: a full disk stops it while nothing is replaced yet
    for (const f of files)
      fs.copyFileSync(path.join(root, name, f), path.join(userData, `${f}.restoring`));
    for (const f of files) keepSyncState(userData, f);
    fs.mkdirSync(replacing, { recursive: true });
    for (const f of files) {
      // the write-ahead log goes too: left behind, it would be read into the restored database
      for (const suffix of ["-wal", "-shm", ""])
        move(path.join(userData, f + suffix), path.join(replacing, f + suffix));
      move(path.join(userData, `${f}.restoring`), path.join(userData, f));
    }
    fs.rmSync(pending);
    keepReplaced();
  } catch (error) {
    for (const [from, to] of moved.reverse()) fs.renameSync(to, from);
    // what could not be taken back stays, kept as replaced at the next start
    if (fs.existsSync(replacing) && !fs.readdirSync(replacing).length) fs.rmdirSync(replacing);
    throw error;
  } finally {
    // also after a failure: it must not be tried again on every start
    fs.rmSync(pending, { force: true });
    for (const f of [SHOWS_DB, SETS_DB])
      fs.rmSync(path.join(userData, `${f}.restoring`), { force: true });
  }
}
