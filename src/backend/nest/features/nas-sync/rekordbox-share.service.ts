import { Injectable, Logger } from "@nestjs/common";
import { app } from "electron";
import fs from "fs";
import os from "os";
import path from "path";
import z from "zod";
import { LedService } from "../led/led.service";
import { openMasterDb } from "../rekordbox-db/rekordbox-db.repository";
import { RekordboxDBService } from "../rekordbox-db/rekordbox-db.service";
import { sameLibrary, shareDir } from "../rekordbox-db/rekordbox-paths";
import { all, run } from "../set-builder/rekordbox-playlists";
import {
  backupRekordbox,
  rekordboxRunning,
  RekordboxSyncService
} from "../set-builder/rekordbox-sync.service";
import { SetBuilderService } from "../set-builder/set-builder.service";
import { writeFileAtomic } from "../song-analysis/data-dir";
import { HubClient, HubError, sha256 } from "./hub-client";
import {
  mergeLibrary,
  PARTY_SONG,
  MergeOptions,
  MergeResult,
  songFolders
} from "./rekordbox-merge";

/** The hub's document of the leading library. */
export const REKORDBOX_KEY = "rekordbox";
/** Files sent or fetched at once. */
const AT_ONCE = 4;
/** A song file still on its way (another program syncs the music) is looked for again after this. */
const AGAIN_MS = 5 * 60_000;

const Hash = z.string().regex(/^[0-9a-f]{64}$/);
/** In rekordbox's share folder, and only there: these paths are written to. */
const SharePath = z
  .string()
  .regex(/^\/PIONEER\/(USBANLZ|Artwork)\/[^\\:]+$/)
  .refine((p) => !p.split("/").includes(".."));
const LibraryDocSchema = z.object({
  /** The computer that leads: another one that starts to takes over. */
  id: z.string(),
  source: z.string(),
  at: z.number(),
  /** master.db, one file. */
  library: Hash,
  /** The songs' analysis and artwork files. */
  files: z.record(SharePath, Hash)
});

export type RekordboxRole = "lead" | "follow" | "both";
export interface RekordboxShare {
  role: RekordboxRole;
  /** This computer as the leader. */
  id: string;
}

export interface RekordboxShareStatus {
  /** Waits until rekordbox is closed. */
  waiting: boolean;
  /** It waits with a newer library to take, not only with its own to send. */
  behind: boolean;
  /** When the library it has was sent by the leader, and by which computer. */
  at: number | null;
  source: string | null;
  /** Songs whose file is not on this computer yet. */
  missing: number;
  /** Both ways: songs each computer has as an entry of its own. */
  doubles: number;
  error: string | null;
}

interface State {
  /** The hub's version sent or taken last. */
  rev: number;
  at: number;
  source: string;
  missing: number;
  /** Both ways: see MergeResult. */
  doubles?: number;
  held?: string[];
  /**
   * Both ways: songs that are in another place here than on the other computer (MergeResult.apart).
   * Sent once: counted every time, the computers would send to each other without end.
   */
  apart?: string[];
  /** RekordboxShare.id of the computer that sent this version. */
  by?: string;
  /** rekordbox's change counter then: a lower one is an older library, put back from a backup. */
  counter?: number;
  /** master.db when it was last sent or found to be like the hub's (size and time). */
  sent?: string;
  /** The master.db this is about. */
  file: string;
}

/** Runs `work` for all items, a few at a time; the first failure ends it. */
async function forAll<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
  const queue = items.values();
  let failed = false;
  const worker = async () => {
    for (const item of queue) {
      if (failed) return;
      await work(item).catch((error) => {
        failed = true;
        throw error;
      });
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
}

/**
 * The rekordbox library of one computer (it leads) on the others, or the same one on all (both
 * ways): songs, beat grids, cues, tags and playlists, see mergeLibrary. Both ways, a computer takes
 * the hub's version before it sends its own; `base.db` is the version both had last. rekordbox must
 * be closed on both to send and to take. The music itself is not sent (Syncthing or the like
 * brings it).
 */
@Injectable()
export class RekordboxShareService {
  private readonly logger = new Logger(RekordboxShareService.name);
  private waiting = false;
  private behind = false;
  private error: string | null = null;
  private lookedAt = 0;
  /** The sync under way: the next one waits for it, both use the same files. */
  private running: Promise<unknown> = Promise.resolve();
  /** Counts resets: a sync from before one saves nothing. */
  private resets = 0;
  private startedAt = 0;

  constructor(
    private readonly rekordbox: RekordboxDBService,
    private readonly playlists: RekordboxSyncService,
    private readonly library: SetBuilderService,
    private readonly led: LedService
  ) {}

  status(): RekordboxShareStatus {
    const state = this.state();
    return {
      waiting: this.waiting,
      behind: this.waiting && this.behind,
      at: state?.at ?? null,
      source: state?.source ?? null,
      missing: state?.missing ?? 0,
      doubles: state?.doubles ?? 0,
      error: this.error
    };
  }

  /** Another role, hub or none: starts over, and nothing counts as deleted. */
  reset(): void {
    this.resets++;
    this.forget();
  }

  private forget(): void {
    this.waiting = false;
    this.behind = false;
    this.error = null;
    this.lookedAt = 0;
    fs.rmSync(this.at("state.json"), { force: true });
  }

  /** Sends or takes what is new. `rev`: the hub's version; `go`: false once it has to stop. */
  sync(hub: HubClient, share: RekordboxShare, rev: number, go: () => boolean): Promise<void> {
    const next = this.running.then(() => this.pass(hub, share, rev, go));
    this.running = next.catch(() => undefined);
    return next;
  }

  private async pass(
    hub: HubClient,
    share: RekordboxShare,
    rev: number,
    go: () => boolean
  ): Promise<void> {
    if (!go()) return;
    this.startedAt = this.resets;
    try {
      await fs.promises.mkdir(this.at(""), { recursive: true });
      if (share.role === "lead") await this.send(hub, share.id, rev, go);
      else if (share.role === "follow") await this.take(hub, rev, go, false);
      else await this.exchange(hub, share.id, rev, go);
      this.error = null;
    } catch (error) {
      if (error instanceof HubError) throw error;
      const { message } = error as Error;
      if (message !== this.error) this.logger.error(`rekordbox library sync failed: ${message}`);
      this.error = message;
    }
  }

  // --- both ways

  private async exchange(
    hub: HubClient,
    id: string,
    rev: number,
    go: () => boolean
  ): Promise<void> {
    const file = this.rekordbox.databasePath;
    const last = this.state();
    // an older library, here or on the hub, put back from a backup: what it lacks is not deleted
    if (last && rev < last.rev) this.forget();
    else if (last && (await this.stamp(file)) !== last.sent) {
      const counter = await this.rekordbox.withOwnConnection(counterOf);
      if (counter < (last.counter ?? 0)) this.forget();
    }
    await this.take(hub, rev, go, true);
    const state = this.state();
    // only on top of the hub's version
    if (!this.waiting && go() && (state?.rev ?? 0) >= rev) await this.send(hub, id, rev, go, true);
  }

  /** The songs not taken yet go back as they came. */
  private async addHeld(copy: string, held: string[]): Promise<void> {
    const theirs = this.at("held.db");
    await fs.promises.copyFile(this.at("base.db"), theirs);
    const both = { ...NO_FILES, wins: true, held, hold: false };
    await this.withFile(copy, (db) =>
      mergeLibrary(db, theirs, this.at("base.db"), { files: false, both })
    );
  }

  /** What `copy` has that the hub's version has not. */
  private async compare(
    copy: string,
    options: Pick<MergeOptions, "settled" | "samePaths">
  ): Promise<MergeResult> {
    const theirs = this.at("compare.db");
    await fs.promises.copyFile(this.at("base.db"), theirs);
    return this.withFile(theirs, (db) =>
      mergeLibrary(db, copy, this.at("base.db"), { files: false, rehearse: true, ...options })
    );
  }

  /** The analysis and artwork files of the version both had last. */
  private baseFiles(): Record<string, string> {
    try {
      return JSON.parse(fs.readFileSync(this.at("base-files.json"), "utf8"));
    } catch {
      return {};
    }
  }

  // --- the leading computer

  private async send(
    hub: HubClient,
    id: string,
    rev: number,
    go: () => boolean,
    both = false
  ): Promise<void> {
    const file = this.rekordbox.databasePath;
    const state = this.state();
    const stamp = await this.stamp(file);
    if (state && rev === state.rev && stamp === state.sent) {
      this.waiting = false;
      return;
    }
    if (!both && state && rev > state.rev) {
      const { data } = LibraryDocSchema.safeParse((await hub.get(REKORDBOX_KEY)).doc);
      if (data && data.id !== id)
        throw new Error(
          `${data.source} sent its library: only one computer can lead. Choose "Both ways" on both, or switch the rekordbox library off here`
        );
    }
    if ((this.waiting = await rekordboxRunning())) return;
    const copy = this.at("send.db");
    await this.snapshot(file, copy);
    // opened or written meanwhile: the copy may be half of each
    if ((await rekordboxRunning()) || (await this.stamp(file)) !== stamp) return;
    const counter = await this.withFile(copy, counterOf);
    if (state?.held?.length) await this.addHeld(copy, state.held);
    const songs = await this.withFile(copy, (db) =>
      all<{ AnalysisDataPath: string | null; ImagePath: string | null }>(
        db,
        `SELECT AnalysisDataPath, ImagePath FROM djmdContent
         WHERE rb_local_deleted = 0 AND (FolderPath IS NULL OR NOT ${PARTY_SONG})`
      )
    );
    const folders = new Set(
      songs.flatMap(songFolders).filter((f) => SharePath.safeParse(`${f}/x`).success)
    );
    // both ways: files that are not here (a song not taken yet) stay the hub's
    const known = both && state ? this.baseFiles() : {};
    const files = Object.fromEntries(
      Object.entries(known).filter(([to]) => folders.has(path.posix.dirname(to)))
    );
    const here = new Set<string>();
    const hashes = new FileHashes(this.at("hashes.json"));
    for (const folder of folders) {
      if (!go()) return hashes.save();
      const names = await fs.promises
        .readdir(path.join(shareDir(), folder), { withFileTypes: true })
        .catch(() => []);
      for (const name of names) {
        if (!name.isFile()) continue;
        const to = `${folder}/${name.name}`;
        const hash = await hashes.of(path.join(shareDir(), to));
        if (!hash || !SharePath.safeParse(to).success) continue;
        files[to] = hash;
        here.add(to);
      }
    }
    hashes.save();
    const done = {
      ...{ missing: state?.missing ?? 0, doubles: state?.doubles, held: state?.held },
      apart: state?.apart
    };
    if (both && state?.rev && Object.entries(files).every(([to, hash]) => known[to] === hash)) {
      const samePaths = state.by === id;
      const { changed, apart } = await this.compare(copy, { settled: state.apart, samePaths });
      if (!samePaths) done.apart = apart;
      if (!changed) return this.save({ ...state, ...done, counter, sent: stamp });
    }
    const database = new Uint8Array(await fs.promises.readFile(copy));
    const library = sha256(database);
    const where = new Map<string, string>();
    for (const [to, hash] of Object.entries(files))
      if (here.has(to) || !where.has(hash)) where.set(hash, to);
    const missing = await hub.missingFiles([library, ...where.keys()]);
    const lost = missing.map((hash) => where.get(hash)).filter((to) => to && !here.has(to));
    if (lost.length)
      throw new Error(
        `${lost.length} analysis files are neither here nor on the NAS: sync the other computer first`
      );
    await forAll(missing, async (hash) => {
      if (!go()) return;
      if (hash === library) return hub.putFile(hash, database);
      const data = await fs.promises.readFile(path.join(shareDir(), where.get(hash)!));
      await hub.putFile(hash, new Uint8Array(data));
    });
    if (!go()) return;
    const at = Date.now();
    const source = os.hostname();
    const sent = await hub.put(REKORDBOX_KEY, rev, { id, source, at, library, files });
    if (sent === null) return; // another version came first: looked at next time
    if (both) {
      await fs.promises.rename(copy, this.at("base.db"));
      writeFileAtomic(this.at("base-files.json"), JSON.stringify(files));
    }
    this.save({ ...done, by: id, rev: sent, at, source, sent: stamp, counter, file });
    this.logger.log(`rekordbox library sent (${missing.length} new files)`);
  }

  /** Whether the database was written to: LEDroom's and rekordbox's edits change these. */
  private async stamp(file: string): Promise<string> {
    const parts = await Promise.all(
      [file, `${file}-wal`].map((f) => fs.promises.stat(f).catch(() => null))
    );
    if (!parts[0]) throw new Error(`No rekordbox library at ${file}`);
    return parts.map((s) => (s?.size ? `${s.size} ${s.mtimeMs}` : "")).join("|");
  }

  /** One plain file of a database and its write-ahead log. */
  private async snapshot(file: string, to: string): Promise<void> {
    for (const suffix of ["-wal", "-shm", ""]) await fs.promises.rm(to + suffix, { force: true });
    await fs.promises.copyFile(file, to);
    await fs.promises.copyFile(`${file}-wal`, `${to}-wal`).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    await this.withFile(to, async (db) => {
      await run(db, "PRAGMA wal_checkpoint(TRUNCATE)");
      await run(db, "PRAGMA journal_mode = DELETE");
    });
  }

  private async withFile<T>(
    file: string,
    fn: (db: Awaited<ReturnType<typeof openMasterDb>>) => Promise<T>
  ): Promise<T> {
    const db = await openMasterDb(file);
    try {
      return await fn(db);
    } finally {
      await new Promise<void>((res) => db.close(() => res()));
    }
  }

  // --- the computers that follow

  private async take(
    hub: HubClient,
    rev: number,
    go: () => boolean,
    bothWays: boolean
  ): Promise<void> {
    const state = this.state();
    const left = !!state?.missing || !!state?.held?.length;
    const again = left && Date.now() - this.lookedAt > AGAIN_MS;
    if (!rev || (state?.rev === rev && !again)) {
      this.waiting = false;
      this.behind = false;
      return;
    }
    const { doc, rev: newest } = await hub.get(REKORDBOX_KEY);
    const { id: by, library, files, at, source } = LibraryDocSchema.parse(doc);
    this.behind = newest !== state?.rev;

    const file = this.rekordbox.databasePath;
    const stamp = await this.stamp(file);
    // never synced in this role: nothing to tell a delete from, so nothing is deleted
    const base = state && fs.existsSync(this.at("base.db")) ? this.at("base.db") : null;
    const known = base ? this.baseFiles() : {};
    const both = {
      wins: process.platform === "win32",
      held: state?.held ?? [],
      hold: true,
      mineFiles: new Set<string>(),
      theirFiles: new Set<string>()
    };
    // everything is here before anything is replaced
    const hashes = new FileHashes(this.at("hashes.json"));
    let wanted: [to: string, hash: string][] = [];
    // with those of songs the other deleted: an edit of one here counts
    for (const to of Object.keys({ ...known, ...files })) {
      if (!go()) return hashes.save();
      const hash = files[to];
      const mine = await hashes.of(path.join(shareDir(), to));
      if (mine === hash) continue;
      if (hash) wanted.push([to, hash]);
      if (mine && mine !== known[to]) both.mineFiles.add(path.posix.dirname(to));
      if (hash !== known[to]) both.theirFiles.add(path.posix.dirname(to));
    }
    hashes.save();
    const incoming = this.at("incoming");
    await fs.promises.mkdir(incoming, { recursive: true });
    const fetch = async (hash: string) => {
      const to = path.join(incoming, hash);
      if (!go() || fs.existsSync(to)) return;
      await fs.promises.writeFile(`${to}.part`, await hub.getFile(hash), { flush: true });
      await fs.promises.rename(`${to}.part`, to);
    };
    const same = !!base && newest === state?.rev; // only looks for files again
    if (!same) await fetch(library);
    if (!go() || (this.waiting = await rekordboxRunning())) return;

    const lead = this.at("lead.db");
    // a copy: opening it writes to it
    await fs.promises.copyFile(same ? base : path.join(incoming, library), lead);
    const merge = (rehearse: boolean) =>
      this.rekordbox.withOwnConnection((db) =>
        mergeLibrary(db, lead, base, { rehearse, both: bothWays ? both : undefined })
      );
    const plan = await merge(true);
    wanted = wanted.filter(([to]) => !plan.skipped.has(path.posix.dirname(to)));
    await forAll([...new Set(wanted.map(([, hash]) => hash))], fetch);
    if (!go() || (this.waiting = await rekordboxRunning())) return;
    // edited in rekordbox meanwhile: the plan does not know, the next sync makes a new one
    if ((await this.stamp(file)) !== stamp) return;
    if (plan.changed || wanted.length) {
      const backup = await backupRekordbox(file);
      for (const [to, hash] of wanted)
        await replaceFile(path.join(incoming, hash), path.join(shareDir(), to), backup + to);
      if ((this.waiting = await rekordboxRunning())) return; // the next look goes on from here
      await merge(false);
      this.logger.log(
        `rekordbox library of ${source} taken: ${plan.changed} rows, ${wanted.length} files`
      );
    }
    await fs.promises.rename(lead, this.at("base.db"));
    writeFileAtomic(this.at("base-files.json"), JSON.stringify(files));
    await fs.promises.rm(incoming, { recursive: true, force: true });
    this.lookedAt = Date.now();
    const { missing, doubles, held } = plan;
    const counter = await this.rekordbox.withOwnConnection(counterOf);
    this.behind = false;
    const { apart } = state ?? {};
    this.save({ rev: newest, at, source, missing, doubles, held, apart, by, counter, file });
    if (!plan.changed && !wanted.length) return;
    // the pages show the new library, and the sets' playlists get the songs that are here now
    await this.library.refresh().catch(() => undefined);
    this.playlists.changedOutside();
    this.led.takeOutsideSetup();
  }

  // --- what it knows, in a folder of its own

  private at(name: string): string {
    return path.join(app.getPath("userData"), "rekordbox-sync", name);
  }

  /** Null for another library than the one picked now. */
  private state(): State | null {
    try {
      const state = JSON.parse(fs.readFileSync(this.at("state.json"), "utf8")) as State;
      return sameLibrary(state.file, this.rekordbox.databasePath) ? state : null;
    } catch {
      return null; // never synced
    }
  }

  private save(state: State): void {
    if (this.startedAt !== this.resets) return;
    writeFileAtomic(this.at("state.json"), JSON.stringify(state));
  }
}

const NO_FILES = { mineFiles: new Set<string>(), theirFiles: new Set<string>() };

/** rekordbox's change counter: only ever goes up. */
async function counterOf(db: Awaited<ReturnType<typeof openMasterDb>>): Promise<number> {
  const [row] = await all<{ int_1: number }>(
    db,
    "SELECT int_1 FROM agentRegistry WHERE registry_id = 'localUpdateCount'"
  );
  return row?.int_1 ?? 0;
}

/** Puts `from` in the place of `to`, whose old content goes to `backup`. */
async function replaceFile(from: string, to: string, backup: string): Promise<void> {
  if (fs.existsSync(to)) {
    await fs.promises.mkdir(path.dirname(backup), { recursive: true });
    await fs.promises.copyFile(to, backup);
  }
  await fs.promises.mkdir(path.dirname(to), { recursive: true });
  // not moved: two songs may have the same file
  await fs.promises.copyFile(from, `${to}.part`);
  await fs.promises.rename(`${to}.part`, to);
}

/** The files' SHA-256, kept by size and time: thousands of them are not read at every sync. */
class FileHashes {
  private readonly known: Record<string, [stamp: string, hash: string]> = {};

  constructor(private readonly file: string) {
    try {
      this.known = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      // none yet
    }
  }

  /** Null for a file that is not there. */
  async of(file: string): Promise<string | null> {
    const stat = await fs.promises.stat(file).catch(() => null);
    if (!stat) return null;
    const stamp = `${stat.size} ${stat.mtimeMs}`;
    if (this.known[file]?.[0] !== stamp)
      this.known[file] = [stamp, sha256(new Uint8Array(await fs.promises.readFile(file)))];
    return this.known[file][1];
  }

  save(): void {
    writeFileAtomic(this.file, JSON.stringify(this.known));
  }
}
