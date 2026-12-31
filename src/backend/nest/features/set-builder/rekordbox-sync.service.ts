import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from "@nestjs/common";
import type sqlite3 from "@journeyapps/sqlcipher";
import { execFile } from "child_process";
import { app } from "electron";
import fs from "fs";
import path from "path";
import { RekordboxDBService } from "../rekordbox-db/rekordbox-db.service";
import { sameLibrary } from "../rekordbox-db/rekordbox-paths";
import {
  collectionIds,
  readSyncFolder,
  rekordboxEdits,
  sameTracks,
  syncFolderMatches,
  type SyncSet,
  withNeverHere,
  writeSyncFolder
} from "./rekordbox-playlists";
import { NavidromeSyncService } from "./navidrome-sync.service";
import type { DjSet } from "./set-builder.schemas";
import { SetRepository } from "./set.repository";
import { isTestCopy } from "./test-copy";

/** Edits this close together become one write. */
const DEBOUNCE_MS = 2000;
/** How often to look whether rekordbox has quit. */
const POLL_MS = 3000;
const KEEP_BACKUPS = 20;
/** A failed start-up or sync (database locked, not there yet) tries again after this. */
const RETRY_MS = 30_000;

export interface SyncStatus {
  /** "asking": another library was picked, and its playlists differ from the sets (answer()). */
  state: "synced" | "pending" | "waiting" | "syncing" | "error" | "asking";
  error: string | null;
  /** Set tracks the last sync left out: not in the collection. */
  skipped: number;
  /** Bumped when the startup import or prune changed the sets: the page reloads them. */
  setsVersion: number;
}

/**
 * Whether rekordbox is open: it holds the library in memory and would overwrite
 * (or miss) what we write. When the check itself fails, it counts as open.
 */
export function rekordboxRunning(platform = process.platform): Promise<boolean> {
  return new Promise((res) => {
    if (platform === "win32") {
      execFile(
        "tasklist",
        ["/FI", "IMAGENAME eq rekordbox.exe", "/NH"],
        { windowsHide: true },
        (error, out) => res(!!error || /rekordbox\.exe/i.test(out))
      );
    } else {
      // pgrep exits 1 when nothing matches
      execFile("pgrep", ["-x", "rekordbox"], (error) => res(!error || error.code !== 1));
    }
  });
}

function backupRoot(): string {
  let dir = process.cwd();
  try {
    dir = app.getPath("userData");
  } catch {
    // not running under Electron
  }
  return path.join(dir, "rekordbox-backups");
}

/** A copy of master.db (with its WAL) under the app's data, the newest few kept; returns its folder. */
export async function backupRekordbox(source: string): Promise<string> {
  const root = backupRoot();
  const dir = path.join(root, new Date().toISOString().replace(/[:.]/g, "-"));
  await fs.promises.mkdir(dir, { recursive: true });
  try {
    for (const suffix of ["", "-wal", "-shm"]) {
      await fs.promises
        .copyFile(source + suffix, path.join(dir, path.basename(source) + suffix))
        .catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT" || !suffix) throw error; // no WAL is fine, no database is not
        });
    }
  } catch (error) {
    // a failed copy must not count as one of the kept ones
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  const old = (await fs.promises.readdir(root)).sort().slice(0, -KEEP_BACKUPS);
  // one that is in use stays: failing here, every retry of the sync would add another copy
  for (const name of old)
    await fs.promises
      .rm(path.join(root, name), { recursive: true, force: true })
      .catch(() => undefined);
  return dir;
}

/**
 * Keeps rekordbox's "LedRoom Sets" folder a mirror of the app's sets: one playlist
 * per set. Edits sync a moment after they stop; while rekordbox is open they wait
 * until it quits. rekordbox has priority: tracks changed in one of those playlists there
 * come back into the set first, even if the set was edited in the app meanwhile.
 */
@Injectable()
export class RekordboxSyncService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(RekordboxSyncService.name);
  private status: SyncStatus = { state: "synced", error: null, skipped: 0, setsVersion: 0 };
  private timer: NodeJS.Timeout | null = null;
  private startupTimer: NodeJS.Timeout | null = null;
  private busy = false;
  private pending = false;
  /** Asked for with the button: backs up first. */
  private manual = false;
  /** The master.db backed up since the app start: one copy before the first write to it. */
  private backedUp: string | null = null;
  /** Whose tracks count after another library was picked, once the DJ said it. */
  private wins: "sets" | "library" | null = null;
  /** The library that was asked about: the answer counts for no other one picked since. */
  private asked: string | null = null;
  /** The library at the last look (another one picked triggers a sync). */
  private looked: string | null = null;
  private destroyed = false;
  /** The syncs and start-ups under way. */
  private readonly running = new Set<Promise<unknown>>();
  /** rekordbox was open at the last look (its quit triggers a sync). */
  private rekordboxOpen = false;
  /** A start-up passed: until then nothing is written, the folder may hold sets not yet imported. */
  private started = false;

  /** `navidrome` optional: tests run without it. */
  constructor(
    private readonly rekordbox: RekordboxDBService,
    private readonly sets: SetRepository,
    private readonly navidrome?: NavidromeSyncService
  ) {}

  onApplicationBootstrap() {
    // without a start-up nothing is ever written; a test with a library copy of its own may
    if (isTestCopy() && !process.env.LEDROOM_REKORDBOX_DB) return;
    void this.track(this.startup());
  }

  async onModuleDestroy() {
    this.destroyed = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.startupTimer) clearTimeout(this.startupTimer);
    // a write cut off before its playlist ids are saved would make those playlists again
    await Promise.allSettled(this.running);
  }

  /** Has quitting wait for this work. */
  private track<T>(work: Promise<T>): Promise<T> {
    this.running.add(work);
    const done = () => this.running.delete(work);
    work.then(done, done);
    return work;
  }

  /** Sets changed from rekordbox's side: the page reloads them, Navidrome gets them too. */
  private setsChanged() {
    this.status = { ...this.status, setsVersion: this.status.setsVersion + 1 };
    this.navidrome?.request();
  }

  /** Another computer's sets or library came in (the NAS sync): the page and the playlists follow. */
  changedOutside() {
    this.setsChanged();
    this.request();
  }

  getStatus(): SyncStatus {
    return { ...this.status };
  }

  /** A sync soon (after the edits stop), or right away with the button. */
  request(manual = false) {
    this.pending = true;
    this.manual ||= manual;
    if (this.started && !["waiting", "asking"].includes(this.status.state) && !this.busy)
      this.status.state = "pending";
    this.schedule(manual ? 0 : DEBOUNCE_MS);
  }

  /** Another library was picked: the sets stay as they are, or take its playlists' tracks. */
  answer(wins: "sets" | "library") {
    this.wins = wins;
    this.request(true);
  }

  private schedule(ms: number) {
    if (this.destroyed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.tick(), ms);
  }

  private async tick() {
    this.timer = null;
    // the running tick schedules the next one when it ends (a request meanwhile is kept in `pending`)
    if (this.busy) return;
    this.busy = true;
    let next = POLL_MS;
    try {
      next = await this.step();
    } finally {
      this.busy = false;
      this.schedule(next);
    }
  }

  /** One look at rekordbox, and a sync when one is due; returns the delay to the next look. */
  private async step(): Promise<number> {
    if (!this.started) return POLL_MS; // `pending` stays
    const running = await rekordboxRunning();
    // rekordbox just quit: playlists edited there come into the sets now, before an app
    // edit could meet them (rekordbox has priority, it would undo that edit)
    if (!running && this.rekordboxOpen) this.pending = true;
    // another library picked, or the old one again: ask whose tracks count at once, or no longer
    if (this.looked && this.looked !== this.rekordbox.databasePath) this.pending = true;
    this.looked = this.rekordbox.databasePath;
    this.rekordboxOpen = running;
    if (!this.pending) return POLL_MS; // idle: keep watching for that quit
    if (running) {
      const source = this.rekordbox.databasePath;
      const seen = await this.rekordbox
        .withOwnConnection(async (db) => {
          const sets = this.syncSets();
          const { known, differ } = await this.look(db, sets, source);
          // nothing to write: no need to wait for rekordbox to quit
          if (await syncFolderMatches(db, sets, this.sets.removedPlaylistIds())) {
            // as after a write: else a playlist changed back in rekordbox does not look edited,
            // and another library picked next asks nothing
            this.noteSynced(sets, (id) => known.has(id), source);
            return "matches";
          }
          return this.mustAsk(differ, source) ? "ask" : "waiting";
        })
        .catch(() => "waiting" as const);
      if (seen === "matches") {
        this.asked = null;
        this.pending = false;
        this.manual = false;
        this.status = { ...this.status, state: "synced", error: null };
        return POLL_MS;
      }
      if (seen === "ask") {
        this.pending = false; // the answer syncs, once rekordbox has quit
        this.status = { ...this.status, state: "asking", error: null };
        return POLL_MS;
      }
      this.status = { ...this.status, state: "waiting" };
      return POLL_MS;
    }
    this.pending = false;
    const manual = this.manual;
    this.manual = false;
    // a retry by itself keeps showing the failure: the page would announce it again each time
    if (manual || !["error", "asking"].includes(this.status.state))
      this.status = { ...this.status, state: "syncing" };
    try {
      const skipped = await this.sync(manual);
      if (skipped === "ask") {
        this.status = { ...this.status, state: "asking", error: null };
        return this.pending ? 0 : POLL_MS; // the next edit or a click asks again
      }
      if (skipped === null) {
        this.pending = true;
        this.rekordboxOpen = true;
        this.status = { ...this.status, state: "waiting" };
        return POLL_MS;
      }
      this.status = { ...this.status, state: "synced", error: null, skipped };
    } catch (error) {
      this.logger.error(`Syncing the sets to rekordbox failed: ${(error as Error).message}`);
      this.status = { ...this.status, state: "error", error: (error as Error).message };
      // else edits made in rekordbox wait for the next edit here, and undo it
      if (!this.pending) {
        this.pending = true;
        return RETRY_MS;
      }
    }
    return this.pending ? 0 : POLL_MS;
  }

  /**
   * How many tracks were left out; null: rekordbox was opened meanwhile, "ask": the DJ has to say
   * whose tracks count. Nothing is written for these two.
   */
  private sync(manual: boolean): Promise<number | null | "ask"> {
    return this.track(this.syncNow(manual));
  }

  private async syncNow(manual: boolean): Promise<number | null | "ask"> {
    const source = this.rekordbox.databasePath;
    if (manual || this.backedUp !== source) {
      await backupRekordbox(source);
      this.backedUp = source;
      // copying a big library takes a while: rekordbox opened, or another folder picked, meanwhile
      if ((await rekordboxRunning()) || this.rekordbox.databasePath !== source) return null;
    }
    const sets = this.syncSets();
    // the folder's playlists are this app's from here on: a set deleted later must stay so
    if (sets.length) this.sets.markImported();
    const done = await this.rekordbox.withOwnConnection(async (db) => {
      // rekordbox is closed here: its hand edits since the last sync come into the sets first
      const seen = await this.look(db, sets, source);
      const { held, known, synced, moved, differ } = seen;
      let edits = seen.edits;
      if (this.mustAsk(differ, source)) return null;
      if (moved) {
        if (!differ || this.wins === "sets") edits = {}; // seen, not taken
        // what this library holds, before it is noted as the one synced with: should the write
        // fail, the next start must not take the tracks it never had for ones deleted from it
        this.sets.saveSyncedTracks(
          Object.fromEntries(sets.map((s) => [s.id, held.get(s.playlistId ?? "") ?? []]))
        );
      }
      this.wins = this.asked = null;
      this.sets.saveLibrary(source);
      for (const set of sets) {
        if (!edits[set.id]) continue;
        set.trackIds = moved
          ? edits[set.id]
          : withNeverHere(edits[set.id], set.trackIds, known, synced[set.id]);
        this.sets.saveTracks(set.id, set.trackIds);
        // taken: should the write fail, the next sync must not take it again over edits made here
        this.sets.saveSyncedTracks({ [set.id]: edits[set.id] });
      }
      const pulled = Object.keys(edits).length;
      // told before the write, which may fail: the page must not save its old tracks over these
      if (pulled) this.setsChanged();
      const result = await writeSyncFolder(db, sets, this.sets.removedPlaylistIds(), (ids) =>
        this.sets.savePlaylistIds(ids)
      );
      const skipped = new Set(result.skipped);
      this.noteSynced(sets, (id) => !skipped.has(id), source);
      return { result, pulled };
    });
    if (!done) return "ask";
    const { result, pulled } = done;
    if (pulled) this.logger.log(`Took ${pulled} playlist(s) edited in rekordbox into the sets`);
    if (result.changed) this.logger.log(`Synced ${sets.length} sets to rekordbox`);
    return result.skipped.length;
  }

  /** What the library's playlists hold and what was edited there; gives `sets` their playlists in it. */
  private async look(db: sqlite3.Database, sets: SyncSet[], source: string) {
    const folder = await readSyncFolder(db);
    /** Playlist id → its tracks. */
    const held = new Map(folder.map((p) => [p.id, p.trackIds]));
    // an earlier library picked again: its playlist, not a second one next to it
    const earlier = this.sets.earlierPlaylists();
    const removed = this.sets.removedPlaylistIds();
    for (const set of sets) {
      if (set.playlistId && held.has(set.playlistId)) continue;
      const own = folder.find((p) => earlier[p.id] === set.id && !removed.includes(p.id));
      if (!own) continue;
      set.playlistId = own.id;
      this.sets.savePlaylistIds({ [set.id]: own.id });
    }
    const synced = this.sets.syncedTracks();
    const known = await collectionIds(db, [
      ...[...sets, ...folder].flatMap((s) => s.trackIds),
      ...Object.values(synced).flat()
    ]);
    const edits = rekordboxEdits(sets, folder, synced, known);
    const last = this.sets.library();
    const moved = !!last && !sameLibrary(last, source);
    // an older copy of the library: its older playlists look like edits made in rekordbox
    const differ =
      moved &&
      sets.some((s) => {
        const here = s.trackIds.filter((id) => known.has(id));
        return !!edits[s.id] && !sameTracks(edits[s.id], here);
      });
    return { held, known, synced, edits, moved, differ };
  }

  /** Whether the DJ still has to say whose tracks count in this library. */
  private mustAsk(differ: boolean, source: string): boolean {
    if (!differ || (this.wins && this.asked === source)) return false;
    this.wins = null;
    this.asked = source;
    return true;
  }

  /** The playlists of this library hold these sets now. */
  private noteSynced(sets: SyncSet[], isHere: (track: string) => boolean, source: string) {
    const last = this.sets.library();
    // one deleted from this library since stays noted: the next start drops it from the set
    const synced = !last || sameLibrary(last, source) ? this.sets.syncedTracks() : {};
    this.sets.saveSyncedTracks(
      Object.fromEntries(
        sets.map((s) => [s.id, s.trackIds.filter((id) => isHere(id) || synced[s.id]?.includes(id))])
      )
    );
    this.sets.saveLibrary(source);
  }

  private syncSets(): SyncSet[] {
    const ids = this.sets.playlistIds();
    return this.sets
      .list()
      .map((s) => this.sets.get(s.id))
      .filter((s): s is DjSet => !!s)
      .map((s) => ({
        id: s.id,
        name: s.name,
        trackIds: s.trackIds,
        playlistId: ids[s.id] ?? null
      }));
  }

  /**
   * At start: fresh app data takes the sets from the rekordbox folder, once (a new
   * machine, wiped data; not one whose sets were all deleted); set tracks gone from the
   * collection are dropped; then a sync.
   */
  private async startup() {
    let changed = false;
    try {
      if (!this.sets.imported()) {
        const playlists = await this.rekordbox.withOwnConnection(readSyncFolder);
        // none yet: the DJ may still restore the library, or pick its folder in Settings
        if (playlists.length) {
          this.sets.importPlaylists(playlists);
          changed = true;
        }
      }
      const tracks = new Map(
        this.sets.list().map(({ id }) => [id, this.sets.get(id)?.trackIds ?? []])
      );
      // the writer's own test of "in the collection", so the two never disagree
      const inCollection = await this.rekordbox.withOwnConnection((db) =>
        collectionIds(db, [...tracks.values()].flat())
      );
      const last = this.sets.library();
      const synced = this.sets.syncedTracks();
      /** This library never had it (an older copy was picked), so it was not deleted there. */
      const neverHere = (id: string, track: string) =>
        (last && !sameLibrary(last, this.rekordbox.databasePath)) ||
        (synced[id] && !synced[id].includes(track));
      // none of the set tracks found: a wrong or fresh master.db, not tracks deleted by hand
      if (inCollection.size || ![...tracks.values()].some((t) => t.length)) {
        for (const [id, asked] of tracks) {
          // as it is now: edited or deleted while the collection was read
          const trackIds = this.sets.get(id)?.trackIds;
          if (!trackIds) continue;
          const kept = trackIds.filter(
            (t) => inCollection.has(t) || !asked.includes(t) || neverHere(id, t)
          );
          if (kept.length !== trackIds.length) {
            this.sets.saveTracks(id, kept);
            changed = true;
          }
        }
      } else {
        throw new Error("none of the set tracks are in this rekordbox collection");
      }
      // sets not synced yet (rekordbox open all along) are of this library: another one picked
      // before the first sync must not have their tracks dropped
      if (!last && tracks.size) this.sets.saveLibrary(this.rekordbox.databasePath);
    } catch (error) {
      this.logger.warn(`rekordbox sync start-up skipped: ${(error as Error).message}`);
      this.status = { ...this.status, state: "error", error: (error as Error).message };
      // rekordbox's quit is not watched until a start-up passes: a wrong master.db must not
      // be pulled from
      if (!this.destroyed)
        this.startupTimer = setTimeout(() => void this.track(this.startup()), RETRY_MS);
      return;
    } finally {
      if (changed) this.setsChanged();
    }
    this.started = true;
    this.request();
  }
}
