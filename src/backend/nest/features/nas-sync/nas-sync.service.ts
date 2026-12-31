import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from "@nestjs/common";
import { randomUUID } from "crypto";
import { app, safeStorage } from "electron";
import path from "path";
import { isDeepStrictEqual } from "util";
import z from "zod";
import { NAS_SYNC_KEY, SETS_DB, SHOWS_DB } from "../backup/backup-files";
import { BackupService } from "../backup/backup.service";
import { DeckMixService } from "../led/deck-mix.service";
import { LedService } from "../led/led.service";
import { TimelineRepository } from "../led/timeline.repository";
import { SqliteTimelineRepository } from "../led/timeline.sqlite";
import { TransportService } from "../led/transport.service";
import { RekordboxSyncService } from "../set-builder/rekordbox-sync.service";
import { SqliteSetRepository } from "../set-builder/set.repository";
import { isTestCopy } from "../set-builder/test-copy";
import { HubAddress, HubClient, HubError } from "./hub-client";
import {
  REKORDBOX_KEY,
  RekordboxRole,
  RekordboxShare,
  RekordboxShareService,
  RekordboxShareStatus
} from "./rekordbox-share.service";
import { isSet, SetDoc, SetDocs } from "./set-docs";
import { isDjs, ShowDocs, songOf } from "./show-docs";
import type { SyncDocs } from "./sync-docs";

const EVERY_MS = 30_000;

export const NasSyncInputSchema = z.object({
  url: z
    .string()
    .trim()
    .url()
    .regex(/^https?:\/\//i, "http:// or https:// address")
    .transform((url) => url.replace(/\/+$/, "")),
  /** Empty: the saved one. */
  password: z.string().max(500),
  /** Whose data counts where both have some; only asked when the hub has any. */
  keep: z.enum(["nas", "mine"]).optional()
});
type NasSyncInput = z.infer<typeof NasSyncInputSchema>;

interface Config extends HubAddress {
  /** The hub joined; none after a restored backup: the DJ says again whose shows count. */
  hubId?: string;
  /** What this computer does with its rekordbox library; none: it is not synced. */
  rekordbox?: RekordboxShare;
}

/** What the hub has already, for the question whose shows count. */
export interface NasContent {
  songs: number;
  at: number;
  source: string;
}

/** A show changed here and on another computer since both had the same: the DJ picks one. */
export interface ShowConflict {
  songId: string;
  /** Regions in this computer's version, and in the other's. */
  mine: number;
  theirs: number;
  /** The hub's version it is about. */
  rev: number;
}

export interface NasSyncStatus {
  state: "off" | "choose" | "paused" | "syncing" | "synced" | "error";
  url: string | null;
  error: string | null;
  /** Songs and other data changed here that the NAS does not have yet. */
  waiting: number;
  /** When it last was in step with the NAS (ms since 1970). */
  syncedAt: number | null;
  /** Not synced until the DJ picked a version (resolve). */
  conflicts: ShowConflict[];
  rekordbox: (RekordboxShareStatus & { role: RekordboxRole }) | null;
}

/**
 * Keeps the shows, the effect bank, the stages and the DJ sets the same on the DJ's computers
 * through a hub on their NAS (sync-hub/server.mjs), and brings the rekordbox library of one to the
 * others. Every computer works on its own data, also without the hub. A show changed on both waits
 * for the DJ to pick one; of anything else the last to arrive counts, and the hub keeps the other
 * as an older version. Nothing is synced while music plays or in DJ mode.
 */
@Injectable()
export class NasSyncService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(NasSyncService.name);
  private docs: SyncDocs[] | null = null;
  private hub: HubClient | null = null;
  private timer: NodeJS.Timeout | undefined;
  private busy = false;
  /** Counts connects and disconnects: a sync from before one stops. */
  private run = 0;
  private error: string | null = null;
  private syncedAt: number | null = null;
  private readonly conflicts = new Map<string, ShowConflict>();
  private readonly picked = new Map<string, { rev: number; keep: "mine" | "theirs" }>();
  /** Documents sent without an answer: the hub may have them. */
  private readonly unanswered = new Map<string, { json: string; dirty: number }>();

  constructor(
    private readonly led: LedService,
    private readonly transport: TransportService,
    private readonly decks: DeckMixService,
    private readonly backup: BackupService,
    private readonly settings: TimelineRepository,
    private readonly playlists: RekordboxSyncService,
    private readonly library: RekordboxShareService
  ) {}

  onApplicationBootstrap() {
    if (isTestCopy()) return;
    try {
      if (this.config()?.hubId) for (const docs of this.open()) docs.watch();
    } catch (error) {
      this.fail(error);
    }
    this.timer = setInterval(() => void this.sync(), EVERY_MS);
    void this.sync();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
    this.run++;
  }

  status(): NasSyncStatus {
    const config = this.config();
    const joined = !!config?.hubId;
    const rows = joined ? this.open().flatMap((docs) => [...docs.rows().values()]) : [];
    const state = !config
      ? "off"
      : !joined
        ? "choose"
        : this.isPaused()
          ? "paused"
          : this.busy
            ? "syncing"
            : this.error
              ? "error"
              : "synced";
    return {
      state,
      url: config?.url ?? null,
      error: this.error,
      waiting: rows.filter((r) => r.dirty).length,
      syncedAt: this.syncedAt,
      conflicts: [...this.conflicts.values()],
      rekordbox: config?.rekordbox
        ? { role: config.rekordbox.role, ...this.library.status() }
        : null
    };
  }

  /** Joins a hub. One with data in it, without `keep`: joins nothing, says what it has. */
  async connect({ url, password, keep }: NasSyncInput): Promise<{ has: NasContent | null }> {
    if (isTestCopy()) throw new Error("This is a test copy of LEDroom's data: it does not sync");
    const saved = this.config();
    // never to another address than the one it was typed in for
    if (!password && saved?.url !== url) throw new Error("Type the password of the NAS sync");
    if (password && !(await safeStorage.isAsyncEncryptionAvailable()))
      throw new Error("The system key store is unavailable: the password can't be saved safely");
    const encrypted = password
      ? (await safeStorage.encryptStringAsync(password)).toString("base64")
      : saved!.password;
    const address = { url, password: encrypted };
    const client = new HubClient(address);
    const { hub, last, docs } = await client.list();
    if (last && !keep) {
      const songs = Object.keys(docs).filter((key) => songOf(key) !== null).length;
      return { has: { songs, at: last.at, source: last.source } };
    }
    const sets: Record<string, SetDoc> = {};
    for (const key of Object.keys(docs).filter(isSet))
      sets[key] = (await client.get(key)).doc as SetDoc;
    await this.backup.create(); // what is replaced can be put back
    for (const each of this.open()) {
      if (each instanceof SetDocs) each.adopt(sets);
      each.join(docs, keep ?? "mine");
    }
    this.library.reset();
    this.start({ ...address, hubId: hub });
    this.playlists.changedOutside(); // the page may hold a set by its old id
    return { has: null };
  }

  /** Whether this computer's rekordbox library leads, follows the leading one, or is left alone. */
  setRekordbox(role: RekordboxRole | null): void {
    const config = this.config();
    if (!config?.hubId) throw new Error("Connect to the NAS sync first");
    this.library.reset();
    this.start({ ...config, rekordbox: role ? { role, id: randomUUID() } : undefined });
  }

  /** Stops syncing; the data stays as it is, here and on the hub. */
  disconnect(): void {
    this.start(null);
    this.library.reset();
    for (const docs of this.open()) docs.leave();
  }

  /** From here on with these settings: a sync under way stops at its next step. */
  private start(config: Config | null): void {
    this.settings.saveAppData(NAS_SYNC_KEY, config);
    this.run++;
    this.hub = null;
    this.busy = false;
    this.error = null;
    this.syncedAt = null;
    this.conflicts.clear();
    this.picked.clear();
    this.unanswered.clear();
    if (config) void this.sync();
  }

  /** Syncs for the DJ who asks: through when it returns, how it went is in the status. */
  async syncNow(): Promise<void> {
    while (this.busy) await new Promise((r) => setTimeout(r, 100)); // that one may have begun before
    await this.sync();
  }

  /** The DJ's pick for a show changed on two computers. A newer version of the other asks again. */
  async resolve(songId: string, keep: "mine" | "theirs"): Promise<void> {
    const conflict = this.conflicts.get(songId);
    if (!conflict) return;
    this.picked.set(songId, { rev: conflict.rev, keep });
    await this.syncNow();
  }

  /** One pass over everything that differs from the hub. */
  async sync(): Promise<void> {
    if (this.busy) return;
    const run = this.run;
    const go = () => run === this.run && !this.isPaused();
    try {
      const config = this.config();
      if (!config?.hubId || this.isPaused()) return;
      this.busy = true;
      const client = (this.hub ??= new HubClient(config));
      const { hub, docs } = await client.list();
      if (run !== this.run) return;
      if (hub !== config.hubId)
        throw new HubError("The NAS sync was set up anew: disconnect here and connect again");
      const failed: string[] = [];
      for (const own of this.open())
        for (const key of new Set([
          ...Object.keys(docs).filter((k) => own.owns(k)),
          ...own.rows().keys()
        ])) {
          const { rev, dirty } = own.row(key);
          if (!dirty && rev === (docs[key] ?? 0)) continue;
          try {
            await this.syncDoc(own, client, key, docs[key] ?? 0, run, go);
          } catch (error) {
            if (error instanceof HubError) throw error;
            // one that cannot be read must not hold up the others
            this.logger.warn(`${key} not synced: ${(error as Error).message}`);
            failed.push(key);
          }
          if (!go()) return;
        }
      if (failed.length)
        this.fail(
          new Error(
            `${failed.length} ${failed.length === 1 ? "show or setting" : "shows or settings"} could not be synced. Is LEDroom up to date on every computer?`
          )
        );
      if (config.rekordbox)
        await this.library.sync(client, config.rekordbox, docs[REKORDBOX_KEY] ?? 0, go);
      if (run !== this.run || failed.length) return;
      this.error = null;
      this.syncedAt = Date.now();
    } catch (error) {
      if (run === this.run) this.fail(error);
    } finally {
      if (run === this.run) this.busy = false;
    }
  }

  private async syncDoc(
    docs: SyncDocs,
    hub: HubClient,
    key: string,
    listed: number,
    run: number,
    go: () => boolean
  ): Promise<void> {
    let { rev, dirty } = docs.row(key);
    let base = listed;
    // a lower number: the hub's disk was put back from a backup, and it gets this one again
    if (listed > rev) {
      const theirs = await hub.get(key);
      if (!go()) return;
      const lost = this.unanswered.get(key);
      this.unanswered.delete(key);
      if (lost?.json === JSON.stringify(theirs.doc)) {
        docs.sent(key, theirs.rev, lost.dirty);
        ({ rev, dirty } = docs.row(key));
        if (!dirty) return;
      }
      const keep =
        rev === theirs.rev
          ? "mine"
          : dirty
            ? await this.whose(key, rev, docs.read(key).doc, theirs)
            : "theirs";
      if (!keep || !go()) return;
      this.conflicts.delete(songOf(key) ?? "");
      if (keep === "theirs") {
        if (docs.take(key, theirs.doc, theirs.rev, dirty)) this.show(key);
        return;
      }
      if (rev !== theirs.rev)
        this.logger.log(`${key} changed here and on another computer: this one's counts`);
      base = theirs.rev;
    }
    const mine = docs.read(key);
    this.unanswered.set(key, { json: JSON.stringify(mine.doc), dirty: mine.dirty });
    const sent = await hub.put(key, base, mine.doc);
    this.unanswered.delete(key);
    // null: another computer was first, the next sync sees its version
    if (sent !== null && run === this.run) docs.sent(key, sent, mine.dirty);
  }

  /** Which version of a document changed on both counts; null: the DJ is to say. */
  private async whose(
    key: string,
    rev: number,
    mine: unknown,
    theirs: { doc: unknown; rev: number }
  ): Promise<"mine" | "theirs" | null> {
    const songId = songOf(key);
    if (songId === null) return "mine";
    // never the same before (a new song, a show made on both): one only generated gives way
    if (!rev && !(isDjs(theirs.doc) && isDjs(mine))) return isDjs(theirs.doc) ? "theirs" : "mine";
    if (isDeepStrictEqual(JSON.parse(JSON.stringify(mine)), theirs.doc)) return "theirs";
    const pick = this.picked.get(songId);
    this.picked.delete(songId);
    if (pick?.rev === theirs.rev) {
      // this computer's version was never on the hub: it can be put back from the backup
      if (pick.keep === "theirs") await this.backup.create();
      return pick.keep;
    }
    const regions = (doc: unknown) => (doc as { regions?: unknown[] }).regions?.length ?? 0;
    this.conflicts.set(songId, {
      ...{ songId, rev: theirs.rev },
      ...{ mine: regions(mine), theirs: regions(theirs.doc) }
    });
    return null;
  }

  /** What was taken from the hub shows in the app. */
  private show(key: string): void {
    const songId = songOf(key);
    if (songId !== null) this.led.takeOutsideShow(songId);
    else if (key === "stage" || key === "looks") this.led.takeOutsideSetup();
    else if (isSet(key)) this.playlists.changedOutside();
  }

  private isPaused(): boolean {
    return this.transport.isPlaying() || this.decks.isEnabled();
  }

  private config(): Config | null {
    return this.settings.getAppData(NAS_SYNC_KEY) as Config | null;
  }

  private open(): SyncDocs[] {
    if (this.docs) return this.docs;
    const dir = app.getPath("userData");
    const shows = SqliteTimelineRepository.tryOpen(path.join(dir, SHOWS_DB));
    const sets = SqliteSetRepository.tryOpen(path.join(dir, SETS_DB));
    if (!shows || !sets) throw new Error("LEDroom's databases are not available");
    return (this.docs = [
      new ShowDocs(shows, (region) => this.led.namedRegion(region)),
      new SetDocs(sets)
    ]);
  }

  private fail(error: unknown): void {
    const { message } = error as Error;
    if (message !== this.error) this.logger.error(`NAS sync failed: ${message}`);
    this.error = message;
  }
}
