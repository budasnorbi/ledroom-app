import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from "@nestjs/common";
import { randomUUID } from "crypto";
import { app, safeStorage } from "electron";
import fs from "fs";
import path from "path";
import z from "zod";
import { TimelineRepository } from "../led/timeline.repository";
import { RekordboxDBService } from "../rekordbox-db/rekordbox-db.service";
import { sameLibrary } from "../rekordbox-db/rekordbox-paths";
import { writeFileAtomic } from "../song-analysis/data-dir";
import {
  allSongs,
  base,
  login,
  LoginRefused,
  playlists,
  scanLibrary,
  songMatcher,
  subsonic
} from "./navidrome";
import { pluginEnabled } from "../plugins/plugins";
import { SYNC_FOLDER } from "./rekordbox-playlists";
import type { DjSet } from "./set-builder.schemas";
import { SetRepository } from "./set.repository";
import { isTestCopy } from "./test-copy";

const DEBOUNCE_MS = 2000;
/** A failed sync (server restarting, WiFi gone) is tried again by itself after this. */
const RETRY_MS = 5 * 60_000;
/** Before the name of a playlist that was asked for, in the place of its id until that is known. */
const ASKED = "asked:";
/** Key of the server list in the app DB (app_settings); navidrome.json before. */
const STORE_KEY = "navidromeServers";

/** A server as the settings dialog sends it; an empty password keeps the saved one. */
export const NavidromeServerInputSchema = z.object({
  id: z.string().max(100).optional(),
  url: z
    .string()
    .trim()
    .url()
    .regex(/^https?:\/\//i, "http:// or https:// address"),
  username: z.string().trim().min(1).max(200),
  password: z.string().max(500)
});
export type NavidromeServerInput = z.infer<typeof NavidromeServerInputSchema>;

/** A server as the dialog shows it: never the password. */
export interface NavidromeServerView {
  id: string;
  url: string;
  username: string;
  hasPassword: boolean;
}

interface StoredServer {
  id: string;
  url: string;
  username: string;
  /** Encrypted with the OS key store (safeStorage), base64. */
  password: string;
  /** Set id → the Navidrome playlist it is synced to (or ASKED + its name): only these are ever changed or deleted. */
  playlists: Record<string, string>;
}

export interface NavidromeSyncStatus {
  state: "off" | "synced" | "pending" | "syncing" | "error";
  error: string | null;
  /** Set tracks no server could find in its library (by file path). */
  skipped: number;
  servers: number;
}

function storeFile(): string {
  let dir = process.cwd();
  try {
    dir = app.getPath("userData");
  } catch {
    // not running under Electron
  }
  return path.join(dir, "navidrome.json");
}

/**
 * Mirrors the app's sets to every configured Navidrome server, one playlist per set
 * ("LedRoom Sets / name"), as the rekordbox folder does. Tracks are matched by file
 * path, so the server must scan the same music files. The app wins: playlists it
 * made are overwritten, and deleted with their set; other playlists are never touched.
 */
@Injectable()
export class NavidromeSyncService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(NavidromeSyncService.name);
  private servers: StoredServer[] = [];
  private status: NavidromeSyncStatus = { state: "off", error: null, skipped: 0, servers: 0 };
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private pending = false;
  private destroyed = false;
  /** Server id → why it refused the login: a retry by itself leaves it alone (it may lock out). */
  private readonly refused = new Map<string, string>();
  /** The servers that scanned for missing tracks: a retry by itself does not have them scan again. */
  private readonly scanned = new Set<string>();

  /** `store` optional: tests run without the app DB (navidrome.json then). */
  constructor(
    private readonly rekordbox: RekordboxDBService,
    private readonly sets: SetRepository,
    private readonly store?: TimelineRepository
  ) {
    const saved = store?.getAppData(STORE_KEY) as { servers?: StoredServer[] } | null | undefined;
    if (saved) this.servers = saved.servers ?? [];
    else {
      try {
        this.servers = JSON.parse(fs.readFileSync(storeFile(), "utf8")).servers ?? [];
        // moved into the app DB once; navidrome.json stays as a backup
        if (store) this.save();
      } catch {
        // no servers saved yet
      }
    }
    this.status.servers = this.servers.length;
  }

  onApplicationBootstrap() {
    // edits made while a server was unreachable go up at the next start
    this.request();
  }

  onModuleDestroy() {
    this.destroyed = true;
    if (this.timer) clearTimeout(this.timer);
  }

  getStatus(): NavidromeSyncStatus {
    return { ...this.status };
  }

  listServers(): NavidromeServerView[] {
    return this.servers.map(({ id, url, username, password }) => ({
      id,
      url,
      username,
      hasPassword: !!password
    }));
  }

  /** Replaces the server list; a server left out is forgotten (its playlists stay on it). */
  async saveServers(input: NavidromeServerInput[]): Promise<NavidromeServerView[]> {
    if (input.some((s) => s.password) && !(await safeStorage.isAsyncEncryptionAvailable()))
      throw new Error("The system key store is unavailable: the password can't be saved safely");
    // encrypt before reading this.servers, so a save running meanwhile is not lost
    const encrypted = await Promise.all(
      input.map(async (s) =>
        s.password ? (await safeStorage.encryptStringAsync(s.password)).toString("base64") : null
      )
    );
    this.servers = input.map((s, i) => {
      const old = this.servers.find((o) => o.id === s.id);
      // another server or account: the old playlist ids mean nothing there
      const same = old && base(old.url) === base(s.url) && old.username === s.username;
      return {
        id: old?.id ?? randomUUID(),
        url: s.url,
        username: s.username,
        password: encrypted[i] ?? old?.password ?? "",
        playlists: same ? old.playlists : {}
      };
    });
    this.save();
    this.status.servers = this.servers.length;
    this.request(true);
    return this.listServers();
  }

  /** Nothing to sync to, or switched off in Settings: also stops a sync under way. */
  private isOff(): boolean {
    return !this.servers.length || !pluginEnabled(this.store, "navidrome");
  }

  /** A sync after the edits stop, or right away. */
  request(now = false) {
    if (this.isOff() || isTestCopy()) {
      // a sync queued before the last server went must not run over the "off" state
      this.pending = false;
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
      }
      this.status = { state: "off", error: null, skipped: 0, servers: 0 };
      return;
    }
    this.pending = true;
    this.refused.clear();
    this.scanned.clear();
    if (!this.busy) this.status = { ...this.status, state: "pending" };
    if (this.destroyed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.tick(), now ? 0 : DEBOUNCE_MS);
  }

  private save() {
    if (this.store) return this.store.saveAppData(STORE_KEY, { servers: this.servers });
    fs.mkdirSync(path.dirname(storeFile()), { recursive: true });
    writeFileAtomic(storeFile(), JSON.stringify({ servers: this.servers }, null, 2));
  }

  private async tick() {
    this.timer = null;
    if (this.busy || !this.pending) return;
    this.busy = true;
    this.pending = false;
    /** When to try again by itself. */
    let again: number | null = null;
    // a retry by itself keeps showing the failure until it went well
    if (this.status.state !== "error") this.status = { ...this.status, state: "syncing" };
    try {
      // another library picked: the rekordbox sync first settles whose tracks count, as with its
      // tracks alone the playlists would get shorter
      const library = this.sets.library();
      if (library && !sameLibrary(library, this.rekordbox.databasePath)) {
        if (this.status.state !== "error") this.status = { ...this.status, state: "pending" };
        again = DEBOUNCE_MS;
        return;
      }
      const paths = new Map(
        (await this.rekordbox.getLibrary()).map((t) => [String(t.ID), t.FolderPath])
      );
      const sets = this.sets
        .list()
        .map((s) => this.sets.get(s.id))
        .filter((s): s is DjSet => !!s);
      const errors: string[] = [];
      let skipped = 0;
      for (const server of this.servers) {
        const refusal = this.refused.get(server.id);
        if (refusal) {
          errors.push(refusal);
          continue;
        }
        try {
          skipped = Math.max(skipped, await this.syncServer(server, sets, paths));
        } catch (error) {
          const message = `${server.url}: ${(error as Error).message}`;
          this.logger.error(`Syncing the sets to Navidrome failed: ${message}`);
          errors.push(message);
          if (error instanceof LoginRefused) this.refused.set(server.id, message);
          else again = RETRY_MS;
        } finally {
          this.save(); // playlist ids made before a failure are kept
        }
      }
      this.status = {
        ...this.status,
        state: errors.length ? "error" : "synced",
        error: errors.join("\n") || null,
        skipped
      };
    } catch (error) {
      this.status = { ...this.status, state: "error", error: (error as Error).message };
      again = RETRY_MS;
    } finally {
      this.busy = false;
      // switched off meanwhile: this shows it
      if (this.pending || this.isOff()) this.request(true);
      else if (again && !this.destroyed) {
        this.pending = true;
        this.timer = setTimeout(() => void this.tick(), again);
      }
    }
  }

  private async syncServer(
    server: StoredServer,
    sets: DjSet[],
    paths: Map<string, string>
  ): Promise<number> {
    if (!server.password) throw new LoginRefused("no password saved");
    const { result: password, shouldReEncrypt } = await safeStorage
      .decryptStringAsync(Buffer.from(server.password, "base64"))
      .catch((error: Error) => {
        // app data from another computer: its key store encrypted the password
        this.logger.warn(`Reading the saved Navidrome password failed: ${error.message}`);
        throw new LoginRefused(
          "the saved password can't be read on this computer, type it again in the Navidrome servers"
        );
      });
    // the OS key was rotated: store it under the new key (tick() saves after each server)
    if (shouldReEncrypt)
      server.password = (await safeStorage.encryptStringAsync(password)).toString("base64");
    const session = await login(server.url, server.username, password);
    let match = songMatcher(await allSongs(session));
    const missing = () =>
      sets.some((s) => s.trackIds.some((t) => paths.has(t) && !match(paths.get(t)!)));
    // tracks new to rekordbox may not be scanned yet: scan, then look again
    if (missing() && !this.scanned.has(server.id)) {
      this.scanned.add(server.id);
      if (await scanLibrary(session, this.logger)) match = songMatcher(await allSongs(session));
      else this.scanned.delete(server.id);
    }
    // none found: a fresh rekordbox library, or music the server can't reach right now,
    // which would empty every playlist
    const tracks = sets.flatMap((s) => s.trackIds);
    if (tracks.length && !tracks.some((t) => paths.has(t) && match(paths.get(t)!)))
      throw new Error("none of the set tracks are on this server");
    const found = await playlists(session);
    const existing = new Map(found.map((p) => [p.id, p.name]));
    /** The account's own playlist of that name that no set has yet. */
    const ownNamed = (name: string) => {
      const linked = new Set(Object.values(server.playlists));
      return found.find(
        (p) =>
          p.name === name &&
          !linked.has(p.id) &&
          (!p.owner || p.owner.toLowerCase() === server.username.toLowerCase())
      )?.id;
    };
    // made, but the answer was lost: found by the name of then, the set may have another one now or be gone
    for (const [setId, id] of Object.entries(server.playlists)) {
      if (!id.startsWith(ASKED)) continue;
      const made = ownNamed(id.slice(ASKED.length));
      if (made) server.playlists[setId] = made;
      else delete server.playlists[setId];
    }
    let skipped = 0;
    for (const set of sets) {
      if (this.isOff()) return skipped;
      const songId = set.trackIds.flatMap((t) => {
        const id = paths.has(t) ? match(paths.get(t)!) : null;
        if (!id) skipped++;
        return id ? [id] : [];
      });
      const name = `${SYNC_FOLDER} / ${set.name}`;
      let playlistId: string | undefined = server.playlists[set.id];
      if (!playlistId || !existing.has(playlistId)) {
        // its id was lost (older app data, a backup): take the playlist of that name, not a second one
        playlistId = ownNamed(name);
        if (playlistId) server.playlists[set.id] = playlistId;
      }
      if (playlistId) {
        // with a playlistId, createPlaylist replaces the songs
        if (songId.length) await subsonic(session, "createPlaylist", { playlistId, songId });
        else if (!set.trackIds.length) {
          // but not with none: Navidrome keeps the old ones then (right for a set whose
          // songs are only missing on the server)
          const count = found.find((p) => p.id === playlistId)?.songCount ?? 0;
          const songIndexToRemove = Array.from({ length: count }, (_, i) => String(i));
          if (count) await subsonic(session, "updatePlaylist", { playlistId, songIndexToRemove });
        }
        if (existing.get(playlistId) !== name)
          await subsonic(session, "updatePlaylist", { playlistId, name });
      } else {
        server.playlists[set.id] = ASKED + name;
        this.save();
        const made = await subsonic<{ playlist: { id: string } }>(session, "createPlaylist", {
          name,
          songId
        });
        server.playlists[set.id] = made.playlist.id;
        this.save(); // now: after a quit mid-sync it would be made a second time
      }
    }
    // the set data is new or was lost, and rekordbox's sets are not taken over yet: none was deleted
    if (!this.sets.imported()) return skipped;
    const kept = new Set(sets.map((s) => s.id));
    for (const [setId, playlistId] of Object.entries(server.playlists)) {
      if (kept.has(setId)) continue;
      if (this.isOff()) return skipped;
      if (existing.has(playlistId)) await subsonic(session, "deletePlaylist", { id: playlistId });
      delete server.playlists[setId];
    }
    return skipped;
  }
}
