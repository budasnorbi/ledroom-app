import { RekordboxSyncService } from "@backend/nest/features/set-builder/rekordbox-sync.service";
import {
  readSyncFolder,
  type FolderPlaylist
} from "@backend/nest/features/set-builder/rekordbox-playlists";
import { InMemorySetRepository } from "@backend/nest/features/set-builder/set.repository";
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it, vi } from "vitest";

// rekordbox not running: tasklist finds nothing, pgrep exits 1
const env = vi.hoisted(() => ({ open: false, userData: "" }));
vi.mock("child_process", () => ({
  execFile: (cmd: string, ...rest: unknown[]) => {
    const cb = rest.at(-1) as (e: unknown, out?: string) => void;
    return cmd === "tasklist"
      ? cb(null, env.open ? "rekordbox.exe" : "")
      : cb(env.open ? null : { code: 1 });
  }
}));
vi.mock("electron", () => ({
  app: { getPath: () => env.userData, commandLine: { hasSwitch: () => false } }
}));

const MASTER = path.join(os.tmpdir(), "no-such-folder", "master.db");
const services: RekordboxSyncService[] = [];
afterEach(() => services.splice(0).forEach((s) => s.onModuleDestroy()));

/** The service's start-up against a rekordbox folder and collection, no real database. */
async function startup(sets: InMemorySetRepository, folder: FolderPlaylist[], library: string[]) {
  // the folder read, else the collection check
  const rekordbox = {
    databasePath: MASTER,
    withOwnConnection: async (fn: unknown) => (fn === readSyncFolder ? folder : new Set(library))
  } as never;
  const service = new RekordboxSyncService(rekordbox, sets);
  services.push(service);
  await (service as unknown as { startup(): Promise<void> }).startup();
  service.onModuleDestroy(); // no sync: only the start-up is under test
  return service;
}

const folder: FolderPlaylist[] = [
  { id: "p1", name: "Friday", trackIds: ["a", "b"] },
  { id: "p2", name: "Saturday", trackIds: ["c"] },
  { id: "p3", name: "Sunday", trackIds: [] }
];

describe("RekordboxSyncService start-up", () => {
  it("rebuilds fresh app data from the rekordbox folder, in its order", async () => {
    const sets = new InMemorySetRepository();
    const service = await startup(sets, folder, ["a", "b", "c"]);
    const list = sets.list();
    expect(list.map((s) => s.name)).toEqual(["Friday", "Saturday", "Sunday"]);
    expect(sets.get(list[0].id)?.trackIds).toEqual(["a", "b"]);
    expect(sets.playlistIds()).toEqual({
      [list[0].id]: "p1",
      [list[1].id]: "p2",
      [list[2].id]: "p3"
    });
    expect(service.getStatus().setsVersion).toBe(1);
    // an edit in the app before the first sync isn't taken for one made in rekordbox
    expect(sets.syncedTracks()[list[0].id]).toEqual(["a", "b"]);
  });

  it("does not bring back sets the user deleted", async () => {
    const sets = new InMemorySetRepository();
    sets.markImported();
    sets.delete(sets.create("Deleted before the sync ran").id);
    await startup(sets, folder, ["a", "b", "c"]);
    expect(sets.list()).toEqual([]);
  });

  it("still imports the sets when the library was empty at the first start", async () => {
    const sets = new InMemorySetRepository();
    await startup(sets, [], []);
    await startup(sets, folder, ["a", "b", "c"]);
    expect(sets.list().map((s) => s.name)).toEqual(["Friday", "Saturday", "Sunday"]);
  });

  it("does not import a set that was synced to an empty library and then deleted", async () => {
    const sets = new InMemorySetRepository();
    const service = await startup(sets, [], []);
    const { id } = sets.create("Mine");
    const s = service as unknown as {
      backedUp: string;
      syncNow(manual: boolean): Promise<unknown>;
    };
    s.backedUp = MASTER; // the fake library has no file to copy
    await s.syncNow(false).catch(() => undefined); // the fake library can't be written to
    sets.delete(id);
    await startup(sets, [{ id: "p", name: "Mine", trackIds: [] }], []);
    expect(sets.list()).toEqual([]);
  });

  it("drops set tracks gone from the collection", async () => {
    const sets = new InMemorySetRepository();
    const { id } = sets.create("Set");
    sets.saveTracks(id, ["a", "gone", "b"]);
    await startup(sets, [], ["a", "b"]);
    expect(sets.get(id)?.trackIds).toEqual(["a", "b"]);
  });

  it("keeps set tracks that another library, maybe an older one, does not have", async () => {
    const sets = new InMemorySetRepository();
    const { id } = sets.create("Set");
    sets.saveTracks(id, ["a", "new"]);
    sets.saveLibrary("D:\\rekordbox\\master.db");
    await startup(sets, [], ["a"]);
    expect(sets.get(id)?.trackIds).toEqual(["a", "new"]);
    // nor at the starts after the sync with it, which left "new" out; "b" was there and is deleted
    sets.saveTracks(id, ["a", "new", "b"]);
    sets.saveSyncedTracks({ [id]: ["a", "b"] });
    // the same library, its folder written another way
    sets.saveLibrary(process.platform === "win32" ? MASTER.toUpperCase() : `${MASTER}/`);
    await startup(sets, [], ["a"]);
    expect(sets.get(id)?.trackIds).toEqual(["a", "new"]);
  });

  it("keeps the set tracks when none of them are in the collection (wrong master.db)", async () => {
    const sets = new InMemorySetRepository();
    const { id } = sets.create("Set");
    sets.saveTracks(id, ["a", "b"]);
    const service = await startup(sets, [], []);
    expect(sets.get(id)?.trackIds).toEqual(["a", "b"]);
    expect(service.getStatus().state).toBe("error");
  });
});

describe("RekordboxSyncService before a start-up passed", () => {
  it("writes nothing, and still imports the folder after a set was made meanwhile", async () => {
    const sets = new InMemorySetRepository();
    let locked = true;
    const rekordbox = {
      withOwnConnection: async (fn: unknown) => {
        if (locked) throw new Error("database is locked");
        return fn === readSyncFolder ? folder : new Set(["a", "b", "c"]);
      }
    } as never;
    const navidrome = { request: vi.fn() };
    const service = new RekordboxSyncService(rekordbox, sets, navidrome as never);
    services.push(service);
    const s = service as unknown as {
      startup(): Promise<void>;
      tick(): Promise<void>;
      sync(): Promise<number>;
    };
    const sync = vi.spyOn(s, "sync").mockResolvedValue(0);
    await s.startup();
    sets.create("New");
    service.request();
    expect(service.getStatus().state).toBe("error"); // still said
    await s.tick();
    expect(sync).not.toHaveBeenCalled();
    locked = false;
    await s.startup();
    const names = sets.list().map((x) => x.name);
    expect(names.sort()).toEqual(["Friday", "New", "Saturday", "Sunday"]);
    expect(navidrome.request).toHaveBeenCalled();
    await s.tick();
    expect(sync).toHaveBeenCalledOnce();
  });
});

describe("RekordboxSyncService watching rekordbox", () => {
  it("syncs when rekordbox quits, to take in playlists edited there", async () => {
    const service = new RekordboxSyncService({} as never, new InMemorySetRepository());
    services.push(service);
    const s = service as unknown as {
      started: boolean;
      rekordboxOpen: boolean;
      tick(): Promise<void>;
      sync(): Promise<number>;
    };
    const sync = vi.spyOn(s, "sync").mockResolvedValue(0);
    s.started = true;
    await s.tick(); // closed, nothing pending: no sync
    expect(sync).not.toHaveBeenCalled();
    s.rekordboxOpen = true; // seen open at the last look, closed now
    await s.tick();
    expect(sync).toHaveBeenCalledOnce();
  });

  it("waits when rekordbox is opened while its library is backed up", async () => {
    env.userData = fs.mkdtempSync(path.join(os.tmpdir(), "sync-"));
    const databasePath = path.join(env.userData, "master.db");
    fs.writeFileSync(databasePath, "x");
    const copy = vi.spyOn(fs.promises, "copyFile").mockImplementation(async () => {
      env.open = true;
    });
    const withOwnConnection = vi.fn(async () => {
      throw new Error("still open");
    });
    const service = new RekordboxSyncService(
      { databasePath, withOwnConnection } as never,
      new InMemorySetRepository()
    );
    services.push(service);
    const s = service as unknown as { started: boolean; pending: boolean; tick(): Promise<void> };
    s.started = true;
    s.pending = true;
    try {
      await s.tick();
      expect(withOwnConnection).not.toHaveBeenCalled();
      expect(service.getStatus().state).toBe("waiting");
      env.open = false;
      await s.tick(); // closed again: synced without being asked
      expect(withOwnConnection).toHaveBeenCalledOnce();
    } finally {
      env.open = false;
      copy.mockRestore();
      fs.rmSync(env.userData, { recursive: true, force: true });
    }
  });

  it("tries a failed sync again by itself, showing the failure until it passes", async () => {
    const service = new RekordboxSyncService({} as never, new InMemorySetRepository());
    services.push(service);
    const s = service as unknown as {
      started: boolean;
      rekordboxOpen: boolean;
      tick(): Promise<void>;
      sync(): Promise<number>;
    };
    const states: string[] = [];
    const sync = vi.spyOn(s, "sync").mockImplementation(async () => {
      states.push(service.getStatus().state);
      if (states.length < 3) throw new Error("database is locked");
      return 0;
    });
    s.started = true;
    s.rekordboxOpen = true; // just quit, its database still locked for a moment
    await s.tick();
    expect(service.getStatus().state).toBe("error");
    await s.tick();
    await s.tick();
    await s.tick(); // synced: nothing more to do
    expect(sync).toHaveBeenCalledTimes(3);
    expect(states).toEqual(["syncing", "error", "error"]); // one toast, not one per retry
    expect(service.getStatus().state).toBe("synced");
  });

  it("runs one sync at a time when a press lands while rekordbox is being looked for", async () => {
    const service = new RekordboxSyncService({} as never, new InMemorySetRepository());
    services.push(service);
    const s = service as unknown as {
      started: boolean;
      pending: boolean;
      tick(): Promise<void>;
      sync(): Promise<number>;
    };
    const sync = vi.spyOn(s, "sync").mockResolvedValue(0);
    s.started = true;
    s.pending = true;
    await Promise.all([s.tick(), s.tick()]);
    expect(sync).toHaveBeenCalledOnce();
  });
});
