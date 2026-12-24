import fs from "fs";
import path from "path";
import { z } from "zod";

/** LEDroom's own databases: shows, strips and settings, and the DJ sets. */
export const SHOWS_DB = "ledroom-timeline.db";
export const SETS_DB = "ledroom-sets.db";

/** The newest copies always kept, and the days whose last copy is kept besides. */
const KEEP_NEWEST = 5;
const KEEP_DAYS = 14;

const PARTIAL = "partial";
const REPLACED = "replaced";
const PENDING = "restore.json";
const NAME = /^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/;

const InfoSchema = z.object({ songs: z.number(), sets: z.number() });
const PendingSchema = z.object({ name: z.string().regex(NAME), sets: z.boolean() });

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
  backup(file: string): Promise<unknown>;
  pragma(source: string, options?: { simple: boolean }): unknown;
  prepare(sql: string): { get(): unknown };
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

const sameFile = async (a: string, b: string) => {
  const [x, y] = await Promise.all(
    [a, b].map((f) => fs.promises.readFile(f).catch(() => Buffer.alloc(0)))
  );
  return x.equals(y);
};

/**
 * Copies the databases into a new backup (also while they are in use), checks the copies and
 * drops the old backups, never the one named `keep`. Nothing is kept when nothing changed since
 * the newest one.
 */
export async function createBackup(userData: string, keep?: string): Promise<void> {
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
      await source.backup(copy);
    } finally {
      source.close();
    }
    const db = new Database(copy);
    try {
      db.pragma("journal_mode = DELETE"); // one plain file, no -wal next to it
      const check = db.pragma("quick_check", { simple: true });
      if (check !== "ok") throw new Error(`${file} is damaged: ${String(check)}`);
      const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
      if (file === SHOWS_DB)
        counts.songs = count("SELECT COUNT(DISTINCT songId) AS n FROM regions");
      else counts.sets = count("SELECT COUNT(*) AS n FROM sets");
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
    if (same.every(Boolean)) {
      await fs.promises.rm(partial, { recursive: true, force: true });
      return;
    }
  }
  await fs.promises.writeFile(path.join(partial, "info.json"), JSON.stringify(counts));
  const name = new Date().toISOString().replace(/[:.]/g, "-");
  await fs.promises.rename(partial, path.join(root, name));

  const backups = listBackups(userData);
  const kept = new Set(toKeep(backups));
  for (const old of backups)
    if (!kept.has(old) && old.name !== keep)
      await fs.promises.rm(path.join(root, old.name), { recursive: true, force: true });
}

/** Has the next start put this backup back (applyRestore): the databases are in use until then. */
export function requestRestore(userData: string, name: string, sets: boolean): void {
  if (!listBackups(userData).some((b) => b.name === name)) throw new Error("No such backup");
  fs.writeFileSync(path.join(backupsDir(userData), PENDING), JSON.stringify({ name, sets }));
}

/**
 * Puts back the backup asked for with requestRestore, if any. Only before the databases are
 * opened. The replaced ones go to backups/replaced. All or nothing: when a file cannot be
 * replaced, the ones before it are put back and the error is thrown.
 */
export function applyRestore(userData: string): void {
  const root = backupsDir(userData);
  const pending = path.join(root, PENDING);
  if (!fs.existsSync(pending)) return;
  const moved: [from: string, to: string][] = [];
  const move = (from: string, to: string) => {
    if (!fs.existsSync(from)) return;
    fs.renameSync(from, to);
    moved.push([from, to]);
  };
  try {
    const { name, sets } = PendingSchema.parse(JSON.parse(fs.readFileSync(pending, "utf8")));
    const files = [SHOWS_DB, ...(sets ? [SETS_DB] : [])].filter((f) =>
      fs.existsSync(path.join(root, name, f))
    );
    // copied first: a full disk stops it while nothing is replaced yet
    for (const f of files)
      fs.copyFileSync(path.join(root, name, f), path.join(userData, `${f}.restoring`));
    const replaced = path.join(root, REPLACED);
    fs.rmSync(replaced, { recursive: true, force: true });
    fs.mkdirSync(replaced);
    for (const f of files) {
      // the write-ahead log goes too: left behind, it would be read into the restored database
      for (const suffix of ["-wal", "-shm", ""])
        move(path.join(userData, f + suffix), path.join(replaced, f + suffix));
      move(path.join(userData, `${f}.restoring`), path.join(userData, f));
    }
  } catch (error) {
    for (const [from, to] of moved.reverse()) fs.renameSync(to, from);
    throw error;
  } finally {
    // also after a failure: it must not be tried again on every start
    fs.rmSync(pending, { force: true });
    for (const f of [SHOWS_DB, SETS_DB])
      fs.rmSync(path.join(userData, `${f}.restoring`), { force: true });
  }
}
