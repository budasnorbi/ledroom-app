import sqlite3 from "@journeyapps/sqlcipher";
import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ userData: "", quit: 0 }));
vi.mock("electron", () => ({
  app: {
    getPath: () => env.userData,
    isPackaged: false,
    quit: () => void env.quit++
  },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (s: string) => Buffer.from(s),
    decryptStringAsync: async (b: Buffer) => ({ result: b.toString(), shouldReEncrypt: false })
  }
}));

import {
  applyRestore,
  createBackup,
  listBackups,
  requestRestore,
  SETS_DB,
  SHOWS_DB
} from "@backend/nest/features/backup/backup-files";
import { BackupService } from "@backend/nest/features/backup/backup.service";
import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { SqliteTimelineRepository } from "@backend/nest/features/led/timeline.sqlite";
import { NavidromeSyncService } from "@backend/nest/features/set-builder/navidrome-sync.service";
import { readSyncFolder } from "@backend/nest/features/set-builder/rekordbox-playlists";
import { RekordboxSyncService } from "@backend/nest/features/set-builder/rekordbox-sync.service";
import { SqliteSetRepository } from "@backend/nest/features/set-builder/set.repository";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-restore-"));
let n = 0;
beforeEach(() => {
  env.userData = path.join(root, String(n++));
  env.quit = 0;
  fs.mkdirSync(env.userData);
});
afterAll(() => {
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    // still locked on Windows
  }
});

const file = (name: string) => path.join(env.userData, name);
const openShows = () => SqliteTimelineRepository.tryOpen(file(SHOWS_DB))!;
const openSets = () => SqliteSetRepository.tryOpen(file(SETS_DB))!;
/** What the app's exit does to its databases. */
const close = (repo: unknown) => (repo as { db: { close(): void } }).db.close();

const SYNC = `rb_data_status INTEGER DEFAULT 0, rb_local_data_status INTEGER DEFAULT 0, rb_local_deleted TINYINT DEFAULT 0, rb_local_synced TINYINT DEFAULT 0, usn BIGINT, rb_local_usn BIGINT, created_at DATETIME, updated_at DATETIME`;
const REKORDBOX = `
CREATE TABLE agentRegistry (registry_id TEXT PRIMARY KEY, int_1 BIGINT, created_at DATETIME, updated_at DATETIME);
CREATE TABLE djmdPlaylist (ID TEXT PRIMARY KEY, Seq INTEGER, Name TEXT, ImagePath TEXT, Attribute INTEGER, ParentID TEXT, SmartList TEXT, UUID TEXT, ${SYNC});
CREATE TABLE djmdSongPlaylist (ID TEXT PRIMARY KEY, PlaylistID TEXT, ContentID TEXT, TrackNo INTEGER, UUID TEXT, ${SYNC});
CREATE TABLE djmdCloudFilterPlaylist (ID TEXT PRIMARY KEY, PlaylistUUID TEXT, Seq INTEGER, ParentID TEXT, UUID TEXT, ${SYNC});
CREATE TABLE djmdContent (ID TEXT PRIMARY KEY, rb_local_deleted TINYINT DEFAULT 0);
INSERT INTO agentRegistry (registry_id, int_1) VALUES ('localUpdateCount', 1000);
INSERT INTO djmdContent (ID) VALUES ('a'), ('b'), ('c');`;

describe("restoring a backup", () => {
  it("gives a set the tracks it had in the backup", async () => {
    const db = new sqlite3.Database(":memory:");
    await new Promise<void>((res, rej) => db.exec(REKORDBOX, (e) => (e ? rej(e) : res())));
    fs.writeFileSync(file("master.db"), "");
    const rekordbox = {
      databasePath: file("master.db"),
      withOwnConnection: <T>(fn: (d: sqlite3.Database) => Promise<T>) => fn(db)
    } as never;
    const sync = (sets: SqliteSetRepository) =>
      (
        new RekordboxSyncService(rekordbox, sets) as unknown as {
          sync(manual: boolean): Promise<number>;
        }
      ).sync(false);

    const shows = openShows();
    let sets = openSets();
    const { id } = sets.create("Friday");
    sets.saveTracks(id, ["a", "b", "c"]);
    await sync(sets);
    await createBackup(env.userData);
    // emptied by mistake in the app, and synced
    sets.saveTracks(id, ["a"]);
    await sync(sets);
    expect((await readSyncFolder(db))[0].trackIds).toEqual(["a"]);

    requestRestore(env.userData, listBackups(env.userData)[0].name, true);
    close(shows);
    close(sets);
    applyRestore(env.userData);
    sets = openSets();
    expect(sets.get(id)?.trackIds).toEqual(["a", "b", "c"]);
    await sync(sets); // the first one after the start
    const after = sets.get(id)?.trackIds;
    close(sets);
    expect(after).toEqual(["a", "b", "c"]);
  });

  it("takes the playlist of a set newer than the backup out of rekordbox, not the DJ's own", async () => {
    const db = new sqlite3.Database(":memory:");
    await new Promise<void>((res, rej) => db.exec(REKORDBOX, (e) => (e ? rej(e) : res())));
    fs.writeFileSync(file("master.db"), "");
    const rekordbox = {
      databasePath: file("master.db"),
      withOwnConnection: <T>(fn: (d: sqlite3.Database) => Promise<T>) => fn(db)
    } as never;
    const sync = (sets: SqliteSetRepository) =>
      (
        new RekordboxSyncService(rekordbox, sets) as unknown as {
          sync(manual: boolean): Promise<number>;
        }
      ).sync(false);
    const names = async () => (await readSyncFolder(db)).map((p) => p.name);

    const shows = openShows();
    let sets = openSets();
    sets.saveTracks(sets.create("Friday", 1).id, ["a"]);
    await sync(sets);
    await createBackup(env.userData);
    sets.saveTracks(sets.create("Saturday", 2).id, ["b"]);
    await sync(sets);
    // the DJ's own playlist in the same folder
    await new Promise<void>((res, rej) =>
      db.exec(
        `INSERT INTO djmdPlaylist (ID, Seq, Name, Attribute, ParentID, rb_local_deleted)
         SELECT 'own', 9, 'Mine', 0, ID, 0 FROM djmdPlaylist WHERE Attribute = 1`,
        (e) => (e ? rej(e) : res())
      )
    );
    expect(await names()).toEqual(["Saturday", "Friday", "Mine"]);

    requestRestore(env.userData, listBackups(env.userData)[0].name, true);
    close(shows);
    close(sets);
    applyRestore(env.userData);
    sets = openSets();
    await sync(sets);
    close(sets);
    expect(await names()).toEqual(["Friday", "Mine"]);
  });

  it("without the sets, does not make a second Navidrome playlist of a newer set", async () => {
    const playlists = new Map<string, string>();
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const ok = (body: object = {}) =>
        Response.json({ "subsonic-response": { status: "ok", ...body } });
      if (url.pathname === "/auth/login")
        return Response.json({ token: "t", subsonicSalt: "s", subsonicToken: "t" });
      if (url.pathname === "/api/song")
        return Response.json(
          Number(url.searchParams.get("_start")) ? [] : [{ id: "s1", path: "/music/House/A.mp3" }]
        );
      if (url.pathname === "/rest/getPlaylists")
        return ok({ playlists: { playlist: [...playlists].map(([id, name]) => ({ id, name })) } });
      if (url.pathname === "/rest/createPlaylist") {
        const form = init?.body as URLSearchParams;
        const id = form.get("playlistId") ?? `pl${playlists.size + 1}`;
        playlists.set(id, playlists.get(id) ?? form.get("name")!);
        return ok({ playlist: { id } });
      }
      return ok();
    });
    const library = {
      getLibrary: async () => [{ ID: "a", FolderPath: "D:\\Music\\House\\A.mp3" }]
    } as never;
    const synced = (s: NavidromeSyncService) =>
      vi.waitFor(() => expect(s.getStatus()).toMatchObject({ state: "synced", error: null }), 5000);

    let shows = openShows();
    const sets = openSets();
    let navidrome = new NavidromeSyncService(library, sets, shows);
    await navidrome.saveServers([{ url: "http://nas", username: "dj", password: "x" }]);
    await synced(navidrome);
    await createBackup(env.userData);
    sets.saveTracks(sets.create("Friday").id, ["a"]);
    navidrome.request(true);
    await synced(navidrome);
    navidrome.onModuleDestroy();
    expect([...playlists.values()]).toEqual(["LedRoom Sets / Friday"]);

    requestRestore(env.userData, listBackups(env.userData)[0].name, false);
    close(shows);
    applyRestore(env.userData);
    shows = openShows();
    navidrome = new NavidromeSyncService(library, sets, shows);
    navidrome.request(true); // as at every start
    await synced(navidrome);
    navidrome.onModuleDestroy();
    close(shows);
    close(sets);
    vi.unstubAllGlobals();
    expect([...playlists.values()]).toEqual(["LedRoom Sets / Friday"]);
  });

  it("works in Settings while the present database is damaged", async () => {
    const shows = openShows();
    for (let i = 0; i < 400; i++)
      shows.upsertRegion({
        id: `r${i}`,
        songId: `song ${i}`,
        label: "Drop",
        startMs: 0,
        endMs: 1000,
        effect: { ...DEFAULT_WLED_EFFECT, fx: 1 }
      });
    await createBackup(env.userData);
    const [good] = listBackups(env.userData);
    close(shows);
    // a bad sector in the middle of the file: LEDroom still opens it
    const fd = fs.openSync(file(SHOWS_DB), "r+");
    fs.writeSync(fd, Buffer.alloc(4096, 0x5a), 0, 4096, 4096 * 20);
    fs.closeSync(fd);
    const damaged = openShows();
    const service = new BackupService();
    const error = await service.restore(good.name, false).catch((e: Error) => e);
    close(damaged);
    expect(error).toBeUndefined();
  });
});
