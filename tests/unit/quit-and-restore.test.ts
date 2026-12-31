import sqlite3 from "@journeyapps/sqlcipher";
import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ userData: "", rekordboxOpen: false }));
// rekordbox not running: the real tasklist takes seconds on a busy machine, and may find it open
vi.mock("child_process", () => ({
  execFile: (cmd: string, ...rest: unknown[]) => {
    const cb = rest.at(-1) as (e: unknown, out?: string) => void;
    return cmd === "tasklist"
      ? cb(null, env.rekordboxOpen ? "rekordbox.exe" : "")
      : cb(env.rekordboxOpen ? null : { code: 1 });
  }
}));
vi.mock("electron", () => ({
  app: { getPath: () => env.userData, isPackaged: false, quit: () => undefined },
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
  SETS_DB
} from "@backend/nest/features/backup/backup-files";
import { InMemoryTimelineRepository } from "@backend/nest/features/led/timeline.repository";
import { RekordboxRepository } from "@backend/nest/features/rekordbox-db/rekordbox-db.repository";
import { NavidromeSyncService } from "@backend/nest/features/set-builder/navidrome-sync.service";
import { readSyncFolder } from "@backend/nest/features/set-builder/rekordbox-playlists";
import { RekordboxSyncService } from "@backend/nest/features/set-builder/rekordbox-sync.service";
import {
  InMemorySetRepository,
  SqliteSetRepository
} from "@backend/nest/features/set-builder/set.repository";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-quit-"));
let n = 0;
beforeEach(() => {
  env.userData = path.join(root, String(n++));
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
const openSets = () => SqliteSetRepository.tryOpen(file(SETS_DB))!;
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
const exec = (db: sqlite3.Database, sql: string) =>
  new Promise<void>((res, rej) => db.exec(sql, (e) => (e ? rej(e) : res())));

const syncOf = (rekordbox: unknown, sets: unknown) =>
  new RekordboxSyncService(rekordbox as never, sets as never) as unknown as {
    sync(manual: boolean): Promise<number>;
    onModuleDestroy(): void;
  };

async function rekordboxInMemory() {
  const db = new sqlite3.Database(":memory:");
  await exec(db, REKORDBOX);
  fs.writeFileSync(file("master.db"), "");
  return {
    db,
    rekordbox: {
      databasePath: file("master.db"),
      withOwnConnection: <T>(fn: (d: sqlite3.Database) => Promise<T>) => fn(db)
    }
  };
}

describe("quitting during a Navidrome sync", () => {
  it("does not make the sets' playlists a second time after the restart", async () => {
    const playlists = new Map<string, string>();
    let hangAt = 3; // LEDroom quits while the third set's playlist is asked for
    let creates = 0;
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
        if (++creates === hangAt) return new Promise<Response>(() => undefined);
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
    // the app DB: what is in it when the process ends is all the next start has
    const disk = new Map<string, string>();
    const store = () =>
      Object.assign(new InMemoryTimelineRepository(), {
        getAppData: (k: string) => (disk.has(k) ? JSON.parse(disk.get(k)!) : null),
        saveAppData: (k: string, v: unknown) => void disk.set(k, JSON.stringify(v))
      });
    const sets = new InMemorySetRepository();
    for (const name of ["Friday", "Saturday", "Sunday"])
      sets.saveTracks(sets.create(name).id, ["a"]);

    const first = new NavidromeSyncService(library, sets, store());
    await first.saveServers([{ url: "http://nas", username: "dj", password: "x" }]);
    await vi.waitFor(() => expect(creates).toBe(3), 5000);
    await first.onModuleDestroy(); // the app quits here

    hangAt = -1;
    const second = new NavidromeSyncService(library, sets, store());
    second.request(true);
    await vi.waitFor(() => expect(second.getStatus().state).toBe("synced"), 5000);
    second.onModuleDestroy();
    vi.unstubAllGlobals();
    expect([...playlists.values()].sort()).toEqual([
      "LedRoom Sets / Friday",
      "LedRoom Sets / Saturday",
      "LedRoom Sets / Sunday"
    ]);
  });
});

describe("quitting during a rekordbox sync", () => {
  it("does not make the playlists again when killed while the database closes", async () => {
    const { db, rekordbox } = await rekordboxInMemory();
    const sets = new InMemorySetRepository();
    sets.saveTracks(sets.create("Friday").id, ["a", "b"]);
    let written = () => undefined as void;
    const closing = new Promise<void>((res) => (written = res));
    const killed = {
      ...rekordbox,
      withOwnConnection: async <T>(fn: (d: sqlite3.Database) => Promise<T>) => {
        await rekordbox.withOwnConnection(fn);
        written();
        return new Promise<T>(() => undefined);
      }
    };
    void syncOf(killed, sets).sync(false);
    await closing;
    await syncOf(rekordbox, sets).sync(false); // the next start
    const playlists = await readSyncFolder(db);
    db.close();
    expect(playlists.map((p) => p.name)).toEqual(["Friday"]);
  });

  it("waits for the connection the sync writes on", async () => {
    const key = "ab".repeat(32);
    process.env.MAIN_VITE_REKORDBOX_DB_DECRYPT_KEY = key;
    process.env.LEDROOM_REKORDBOX_DB = file("master.db");
    const made = new sqlite3.Database(file("master.db"));
    await exec(made, `PRAGMA cipher_compatibility = 4; PRAGMA key = '${key}'; ${REKORDBOX}`);
    await new Promise<void>((res) => made.close(() => res()));

    const repo = new RekordboxRepository();
    const sets = new InMemorySetRepository();
    for (let i = 0; i < 10; i++) sets.saveTracks(sets.create(`Set ${i}`).id, ["a", "b", "c"]);
    const sync = syncOf(
      { databasePath: file("master.db"), withOwnConnection: repo.withOwnConnection.bind(repo) },
      sets
    );
    let writing = false;
    let done = false;
    const own = repo.withOwnConnection.bind(repo);
    (sync as unknown as { rekordbox: object }).rekordbox = {
      databasePath: file("master.db"),
      withOwnConnection: <T>(fn: (d: sqlite3.Database) => Promise<T>) =>
        own((db) => {
          writing = true;
          return fn(db);
        })
    };
    const running = sync.sync(false).then(() => (done = true));
    await vi.waitFor(() => expect(writing).toBe(true), 5000);
    // what app.close() does with the two services
    await sync.onModuleDestroy();
    await repo.onModuleDestroy();
    const doneAtExit = done;
    const idsAtExit = Object.keys(sets.playlistIds()).length;
    await running;
    delete process.env.MAIN_VITE_REKORDBOX_DB_DECRYPT_KEY;
    delete process.env.LEDROOM_REKORDBOX_DB;
    expect({ doneAtExit, idsAtExit }).toEqual({ doneAtExit: true, idsAtExit: 10 });
  }, 15_000); // an encrypted database on disk: slow on a busy computer
});

describe("restoring a backup with the DJ sets", () => {
  it("gives a set deleted while rekordbox was open the tracks it had in the backup", async () => {
    const { db, rekordbox } = await rekordboxInMemory();
    let sets = openSets();
    const { id } = sets.create("Friday");
    sets.saveTracks(id, ["a", "b", "c"]);
    await syncOf(rekordbox, sets).sync(false);
    await createBackup(env.userData);
    sets.saveTracks(id, ["a"]); // emptied by mistake, synced
    await syncOf(rekordbox, sets).sync(false);
    sets.delete(id); // rekordbox is open now: its playlist stays until rekordbox quits
    requestRestore(env.userData, listBackups(env.userData)[0].name, true);
    close(sets);
    applyRestore(env.userData);
    sets = openSets();
    expect(sets.get(id)?.trackIds).toEqual(["a", "b", "c"]);
    await syncOf(rekordbox, sets).sync(false);
    const after = sets.get(id)?.trackIds;
    close(sets);
    db.close();
    expect(after).toEqual(["a", "b", "c"]);
  });
});

/** Restores the newest backup, as the next start does. */
function restore(sets: SqliteSetRepository) {
  requestRestore(env.userData, listBackups(env.userData)[0].name, true);
  close(sets);
  applyRestore(env.userData);
  return openSets();
}

describe("restoring a backup of the DJ sets from another time", () => {
  it("one made before the first sync does not take the sets over a second time", async () => {
    const { db, rekordbox } = await rekordboxInMemory();
    let sets = openSets();
    sets.saveTracks(sets.create("Friday").id, ["a"]); // rekordbox is open: not synced yet
    await createBackup(env.userData);
    await syncOf(rekordbox, sets).sync(false);
    sets = restore(sets);
    const app = syncOf(rekordbox, sets) as unknown as { startup(): Promise<void> };
    await app.startup();
    await (app as unknown as RekordboxSyncService).onModuleDestroy();
    const made = sets.list().map((s) => s.name);
    close(sets);
    db.close();
    expect(made).toEqual(["Friday"]);
  });

  it("gives the tracks of the backup when the sets were taken over from rekordbox since", async () => {
    const { db, rekordbox } = await rekordboxInMemory();
    let sets = openSets();
    const { id } = sets.create("Friday");
    sets.saveTracks(id, ["a", "b"]);
    await syncOf(rekordbox, sets).sync(false);
    await createBackup(env.userData);
    // "Start empty": the same playlist, as a new set, and edited
    (sets as unknown as { db: { exec(sql: string): void } }).db.exec("DELETE FROM sets");
    sets.importPlaylists(await readSyncFolder(db));
    sets.saveTracks(sets.list()[0].id, ["a"]);
    await syncOf(rekordbox, sets).sync(false);
    sets = restore(sets);
    await syncOf(rekordbox, sets).sync(false);
    const after = sets.list().map((s) => sets.get(s.id)?.trackIds);
    const playlists = (await readSyncFolder(db)).map((p) => p.trackIds);
    close(sets);
    db.close();
    expect([after, playlists]).toEqual([[["a", "b"]], [["a", "b"]]]);
  });

  it("keeps the tracks that the library picked since does not have", async () => {
    const { sets, id, start, pick, end } = await twoLibraries();
    await createBackup(env.userData);
    pick("b.db");
    await start().sync(false);
    sets.delete(id);
    await start().sync(false);
    const restored = restore(sets);
    const app = start(restored);
    await app.startup();
    await app.onModuleDestroy();
    const after = restored.get(id)?.trackIds;
    close(restored);
    end();
    expect(after).toEqual(["a", "c", "b"]);
  });
});

describe("a playlist edited in rekordbox", () => {
  it("is told to the page before the write, also when that fails", async () => {
    const { db, rekordbox } = await rekordboxInMemory();
    const sets = new InMemorySetRepository();
    const { id } = sets.create("Friday");
    sets.saveTracks(id, ["a", "b"]);
    const sync = syncOf(rekordbox, sets);
    await sync.sync(false);
    await exec(db, "DELETE FROM djmdSongPlaylist WHERE ContentID = 'b'"); // the DJ, in rekordbox
    await exec(db, "UPDATE agentRegistry SET int_1 = NULL"); // the write will fail
    await expect(sync.sync(false)).rejects.toThrow();
    db.close();
    expect(sets.get(id)?.trackIds).toEqual(["a"]);
    // else the page goes on showing, and saving, the old tracks
    expect((sync as unknown as RekordboxSyncService).getStatus().setsVersion).toBe(1);
  });

  it("is taken once: an edit in the app after a failed write stays", async () => {
    const { db, rekordbox } = await rekordboxInMemory();
    const sets = new InMemorySetRepository();
    const { id } = sets.create("Friday");
    sets.saveTracks(id, ["a", "b"]);
    const sync = syncOf(rekordbox, sets);
    await sync.sync(false);
    await exec(db, "DELETE FROM djmdSongPlaylist WHERE ContentID = 'b'"); // the DJ, in rekordbox
    await exec(db, "UPDATE agentRegistry SET int_1 = NULL"); // the write will fail
    await expect(sync.sync(false)).rejects.toThrow();
    sets.saveTracks(id, ["a", "c"]); // the DJ, in LEDroom
    await exec(db, "UPDATE agentRegistry SET int_1 = 2000");
    await sync.sync(false);
    db.close();
    expect(sets.get(id)?.trackIds).toEqual(["a", "c"]);
  });
});

/** Sets synced with one library, then an older copy of it picked. */
async function picked() {
  const { db, rekordbox } = await rekordboxInMemory();
  const sets = openSets();
  const { id } = sets.create("Friday");
  sets.saveTracks(id, ["a", "b"]);
  const sync = syncOf(rekordbox, sets) as ReturnType<typeof syncOf> & {
    step(): Promise<number>;
    started: boolean;
    timer: NodeJS.Timeout | null;
  };
  const service = sync as unknown as RekordboxSyncService;
  sync.started = true;
  await sync.sync(false);
  // the copy: its playlist is from before "b" came into the set
  await exec(db, "DELETE FROM djmdSongPlaylist WHERE ContentID = 'b'");
  fs.writeFileSync(file("older.db"), "");
  rekordbox.databasePath = file("older.db");
  service.request();
  await sync.step();
  const tracks = async () => (await readSyncFolder(db)).map((p) => p.trackIds);
  const end = () => {
    sync.onModuleDestroy();
    close(sets);
    db.close();
  };
  return { db, rekordbox, sets, id, sync, service, tracks, end };
}

describe("another rekordbox library picked, an older copy", () => {
  it("nothing is taken or written before the DJ says whose tracks count", async () => {
    const { sets, id, sync, service, tracks, end } = await picked();
    expect(service.getStatus().state).toBe("asking");
    service.request(); // an edit meanwhile
    await sync.step();
    expect(service.getStatus().state).toBe("asking");
    expect([sets.get(id)?.trackIds, await tracks()]).toEqual([["a", "b"], [["a"]]]);
    service.answer("sets");
    await sync.step();
    expect(service.getStatus().state).toBe("synced");
    expect([sets.get(id)?.trackIds, await tracks()]).toEqual([["a", "b"], [["a", "b"]]]);
    end();
  });

  it("takes its playlists when the DJ says so, and does not ask again", async () => {
    const { sets, id, sync, service, tracks, end } = await picked();
    service.answer("library");
    await sync.step();
    expect([sets.get(id)?.trackIds, await tracks()]).toEqual([["a"], [["a"]]]);
    service.request();
    await sync.step();
    expect(service.getStatus().state).toBe("synced");
    end();
  });
});

describe("which library the sets were synced with", () => {
  it("an answer counts for the library that was asked about, not for one picked after it", async () => {
    const { rekordbox, sets, id, sync, service, end } = await picked();
    service.answer("library");
    fs.writeFileSync(file("third.db"), "");
    rekordbox.databasePath = file("third.db");
    await sync.step();
    expect(service.getStatus().state).toBe("asking");
    expect(sets.get(id)?.trackIds).toEqual(["a", "b"]);
    end();
  });

  it("the question goes away when the first library is picked again", async () => {
    const { db, rekordbox, sync, service, end } = await picked();
    rekordbox.databasePath = file("master.db");
    const [{ id }] = await readSyncFolder(db);
    await exec(
      db,
      `INSERT INTO djmdSongPlaylist (ID, PlaylistID, ContentID, TrackNo) VALUES ('x', '${id}', 'b', 2)`
    );
    await sync.step(); // no edit, no click
    expect(service.getStatus().state).toBe("synced");
    end();
  });

  it("is noted also while rekordbox stays open and nothing is to be written", async () => {
    const { db, rekordbox, sets, sync, service, end } = await picked();
    service.answer("sets");
    await sync.step();
    (sets as unknown as { db: { exec(sql: string): void } }).db.exec(
      "DELETE FROM meta WHERE key = 'library'" // as before the update
    );
    env.rekordboxOpen = true;
    service.request();
    await sync.step();
    env.rekordboxOpen = false;
    expect(service.getStatus().state).toBe("synced");
    await exec(db, "DELETE FROM djmdSongPlaylist WHERE ContentID = 'b'");
    rekordbox.databasePath = file("master.db");
    service.request();
    await sync.step();
    expect(service.getStatus().state).toBe("asking");
    end();
  });

  it("stays known when a backup from before is put back", async () => {
    let sets = openSets();
    sets.create("Friday");
    await createBackup(env.userData);
    sets.saveLibrary(file("master.db"));
    close(sets);
    requestRestore(env.userData, listBackups(env.userData)[0].name, true);
    applyRestore(env.userData);
    sets = openSets();
    const library = sets.library();
    close(sets);
    expect(library).toBe(file("master.db"));
  });

  it("a track deleted from it while LEDroom runs leaves the set at the next start", async () => {
    const { db, rekordbox } = await rekordboxInMemory();
    const sets = new InMemorySetRepository();
    const { id } = sets.create("Friday");
    sets.saveTracks(id, ["a", "b"]);
    await syncOf(rekordbox, sets).sync(false);
    await exec(db, "UPDATE djmdContent SET rb_local_deleted = 1 WHERE ID = 'b'");
    await syncOf(rekordbox, sets).sync(false); // rekordbox quit
    const next = syncOf(rekordbox, sets) as unknown as {
      startup(): Promise<void>;
      onModuleDestroy(): Promise<void>;
    };
    await next.startup();
    await next.onModuleDestroy();
    db.close();
    expect(sets.get(id)?.trackIds).toEqual(["a"]);
  });
});

/** Library A with the set "Friday" (a, b, c), and B, a copy without "c" nor the playlists. */
async function twoLibraries() {
  const { db: a, rekordbox } = await rekordboxInMemory();
  const b = new sqlite3.Database(":memory:");
  await exec(b, `${REKORDBOX} DELETE FROM djmdContent WHERE ID = 'c';`);
  fs.writeFileSync(file("b.db"), "");
  const dbs: Record<string, sqlite3.Database> = { "master.db": a, "b.db": b };
  rekordbox.withOwnConnection = (fn) => fn(dbs[path.basename(rekordbox.databasePath)]);
  const sets = openSets();
  sets.markImported();
  const { id } = sets.create("Friday");
  sets.saveTracks(id, ["a", "c", "b"]);
  const start = (repo = sets) =>
    syncOf(rekordbox, repo) as ReturnType<typeof syncOf> & {
      startup(): Promise<void>;
      step(): Promise<number>;
      started: boolean;
    };
  const pick = (name: string) => void (rekordbox.databasePath = file(name));
  const end = () => {
    close(sets);
    a.close();
    b.close();
  };
  await start().sync(false);
  return { a, b, sets, id, start, pick, end };
}
const names = async (db: sqlite3.Database) => (await readSyncFolder(db)).map((p) => p.name);

describe("two rekordbox libraries in turn", () => {
  it("the first one picked again keeps one playlist per set", async () => {
    const { a, sets, id, start, pick, end } = await twoLibraries();
    pick("b.db");
    await start().sync(false);
    pick("master.db");
    expect(await start().sync(false)).toBe(0); // the same tracks: nothing to ask
    expect(await names(a)).toEqual(["Friday"]);
    // deleted while the other one is picked: its playlist goes there too
    pick("b.db");
    await start().sync(false);
    sets.delete(id);
    await start().sync(false);
    pick("master.db");
    await start().sync(false);
    expect(await names(a)).toEqual([]);
    end();
  });

  it("a set keeps the track the other library lacks after an edit there in rekordbox", async () => {
    const { b, sets, id, start, pick, end } = await twoLibraries();
    pick("b.db");
    await start().sync(false);
    await exec(b, "DELETE FROM djmdSongPlaylist WHERE ContentID = 'b'"); // the DJ, in rekordbox
    await start().sync(false);
    expect(sets.get(id)?.trackIds).toEqual(["a", "c"]);
    end();
  });

  it("a set keeps that track when the first write there failed", async () => {
    const { b, sets, id, start, pick, end } = await twoLibraries();
    pick("b.db");
    await exec(b, "UPDATE agentRegistry SET int_1 = NULL"); // the write will fail
    await expect(start().sync(false)).rejects.toThrow();
    const next = start();
    await next.startup();
    await next.onModuleDestroy();
    expect(sets.get(id)?.trackIds).toEqual(["a", "c", "b"]);
    end();
  });

  it("a set never synced keeps its tracks when another library is picked", async () => {
    const { sets, start, pick, end } = await twoLibraries();
    const { id } = sets.create("Saturday");
    sets.saveTracks(id, ["c", "a"]);
    (sets as unknown as { db: { exec(sql: string): void } }).db.exec(
      "DELETE FROM meta WHERE key = 'library'; UPDATE sets SET rekordboxTracks = NULL"
    );
    for (const library of ["master.db", "b.db"]) {
      pick(library);
      const app = start();
      await app.startup();
      await app.onModuleDestroy();
    }
    expect(sets.get(id)?.trackIds).toEqual(["c", "a"]);
    end();
  });

  it.each([true, false])("asks as soon as it is picked, rekordbox open: %s", async (open) => {
    const { a, b, sets, id, start, pick, end } = await twoLibraries();
    pick("b.db");
    await start().sync(false);
    await exec(b, "DELETE FROM djmdSongPlaylist WHERE ContentID = 'b'"); // an older copy
    pick("master.db");
    await start().sync(false);
    const app = start();
    const service = app as unknown as RekordboxSyncService;
    app.started = true;
    await app.step();
    env.rekordboxOpen = open;
    pick("b.db"); // Settings: no edit, no click
    await app.step();
    expect(service.getStatus().state).toBe("asking");
    service.answer("sets");
    await app.step();
    env.rekordboxOpen = false;
    await app.step();
    await app.onModuleDestroy();
    expect(service.getStatus().state).toBe("synced");
    expect(sets.get(id)?.trackIds).toEqual(["a", "c", "b"]);
    expect((await readSyncFolder(b)).map((p) => p.trackIds)).toEqual([["a", "b"]]);
    expect(await names(a)).toEqual(["Friday"]);
    end();
  });
});

describe("a playlist changed back in rekordbox", () => {
  it("counts as edited after the set matched it while rekordbox was open", async () => {
    const { a, sets, id, start, end } = await twoLibraries();
    const app = start();
    app.started = true;
    env.rekordboxOpen = true;
    sets.saveTracks(id, ["a", "c"]);
    await exec(a, "DELETE FROM djmdSongPlaylist WHERE ContentID = 'b'"); // the same, there
    (app as unknown as RekordboxSyncService).request();
    await app.step();
    const [{ id: p }] = await readSyncFolder(a);
    await exec(
      a,
      `INSERT INTO djmdSongPlaylist (ID, PlaylistID, ContentID, TrackNo) VALUES ('x', '${p}', 'b', 9)`
    );
    await app.step();
    env.rekordboxOpen = false;
    await app.step();
    await app.onModuleDestroy();
    expect(sets.get(id)?.trackIds).toEqual(["a", "c", "b"]);
    end();
  });
});

describe("taking the sets over from rekordbox", () => {
  it("is all or nothing: cut off, the next start does not make them twice", async () => {
    const sets = openSets();
    const playlists = ["One", "Two"].map((name) => ({ id: name, name, trackIds: ["a"] }));
    const full = vi.spyOn(sets, "saveSyncedTracks").mockImplementationOnce(() => {
      throw new Error("database or disk is full");
    });
    expect(() => sets.importPlaylists(playlists)).toThrow("full");
    full.mockRestore();
    sets.importPlaylists(playlists);
    const made = sets.list().map((s) => s.name);
    close(sets);
    expect(made).toEqual(["One", "Two"]);
  });
});

describe("a sync whose playlist ids cannot be saved", () => {
  it("makes each playlist once, however often it is tried again", async () => {
    const { db, rekordbox } = await rekordboxInMemory();
    const sets = new InMemorySetRepository();
    sets.saveTracks(sets.create("Friday").id, ["a", "b"]);
    const full = vi.spyOn(sets, "savePlaylistIds").mockImplementation(() => {
      throw new Error("database or disk is full");
    });
    const sync = syncOf(rekordbox, sets);
    for (let i = 0; i < 3; i++) await expect(sync.sync(false)).rejects.toThrow("full");
    full.mockRestore();
    await sync.sync(false); // space again
    const playlists = await readSyncFolder(db);
    db.close();
    expect(playlists.map((p) => [p.name, p.trackIds])).toEqual([["Friday", ["a", "b"]]]);
  });

  it("makes the playlist when the commit fails after they were saved", async () => {
    const { db, rekordbox } = await rekordboxInMemory();
    const sets = new InMemorySetRepository();
    const { id } = sets.create("Friday");
    sets.saveTracks(id, ["a", "b"]);
    const sync = syncOf(rekordbox, sets);
    const real = db.run.bind(db) as (...args: unknown[]) => unknown;
    const run = vi
      .spyOn(db, "run")
      .mockImplementation(((...args: unknown[]) =>
        args[0] === "COMMIT"
          ? (args[2] as (e: Error) => void)(new Error("database is locked"))
          : real(...args)) as never);
    await expect(sync.sync(false)).rejects.toThrow("locked");
    run.mockRestore();
    sets.saveTracks(id, ["a", "c"]); // the DJ, in LEDroom
    await sync.sync(false);
    const playlists = await readSyncFolder(db);
    db.close();
    expect(playlists.map((p) => [p.name, p.trackIds])).toEqual([["Friday", ["a", "c"]]]);
    expect(sets.get(id)?.trackIds).toEqual(["a", "c"]);
  });
});

describe("copies of master.db before a sync", () => {
  it("one that cannot be deleted does not stop the sync", async () => {
    const { db, rekordbox } = await rekordboxInMemory();
    const backups = file("rekordbox-backups");
    for (let d = 10; d < 15; d++)
      fs.mkdirSync(path.join(backups, `2026-12-${d}T10-00-00-000Z`), { recursive: true });
    const sets = new InMemorySetRepository();
    sets.create("Friday");
    // the oldest copy is open in another program
    const inUse = vi
      .spyOn(fs.promises, "rm")
      .mockRejectedValue(Object.assign(new Error("resource busy"), { code: "EBUSY" }));
    try {
      await syncOf(rekordbox, sets).sync(false);
    } finally {
      inUse.mockRestore();
    }
    const playlists = await readSyncFolder(db);
    db.close();
    expect(playlists.map((p) => p.name)).toEqual(["Friday"]);
  });

  it("another rekordbox folder picked meanwhile gets one too before the first write", async () => {
    const { db, rekordbox } = await rekordboxInMemory();
    const sync = syncOf(rekordbox, new InMemorySetRepository());
    await sync.sync(false);
    await sync.sync(false);
    fs.writeFileSync(file("other.db"), "");
    rekordbox.databasePath = file("other.db");
    await new Promise((r) => setTimeout(r, 5)); // the copies are named after the time
    await sync.sync(false);
    db.close();
    const root = file("rekordbox-backups");
    const copied = fs.readdirSync(root).flatMap((d) => fs.readdirSync(path.join(root, d)));
    expect(copied.sort()).toEqual(["master.db", "other.db"]);
  });

  it("failed ones do not push the good ones out", async () => {
    const { db, rekordbox } = await rekordboxInMemory();
    const backups = file("rekordbox-backups");
    for (let d = 10; d < 30; d++) {
      const dir = path.join(backups, `2026-12-${d}T10-00-00-000Z`);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "master.db"), "good");
    }
    const sync = syncOf(rekordbox, new InMemorySetRepository());
    // the disk is full: every edit's sync tries, and fails, to make the first copy
    const full = vi
      .spyOn(fs.promises, "copyFile")
      .mockRejectedValue(Object.assign(new Error("no space left"), { code: "ENOSPC" }));
    for (let i = 0; i < 5; i++) {
      await expect(sync.sync(false)).rejects.toThrow("no space left");
      await new Promise((r) => setTimeout(r, 5));
    }
    full.mockRestore();
    await sync.sync(false); // space again
    db.close();
    const usable = fs
      .readdirSync(backups)
      .filter((d) => fs.existsSync(path.join(backups, d, "master.db")));
    expect(usable).toHaveLength(20);
  });
});
