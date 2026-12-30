import { safeStorage } from "electron";
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ userData: "", encryption: true, key: "enc", testCopy: false }));

vi.mock("electron", () => ({
  app: { getPath: () => env.userData, commandLine: { hasSwitch: () => env.testCopy } },
  // a stand-in for the OS key store: reversible, but never the plain text; `key` rotates it
  safeStorage: {
    isAsyncEncryptionAvailable: async () => env.encryption,
    encryptStringAsync: async (s: string) => Buffer.from(`${env.key}:${s}`),
    decryptStringAsync: async (b: Buffer) => {
      const [key, ...rest] = b.toString().split(":");
      if (key === "other-computer") throw new Error("Error while decrypting the ciphertext");
      return { result: rest.join(":"), shouldReEncrypt: key !== env.key };
    }
  }
}));

import { NavidromeSyncService } from "@backend/nest/features/set-builder/navidrome-sync.service";
import { InMemorySetRepository } from "@backend/nest/features/set-builder/set.repository";
import { setPlugin } from "@backend/nest/features/plugins/plugins";
import { InMemoryTimelineRepository } from "@backend/nest/features/led/timeline.repository";

/** An in-memory Navidrome: login, the native song list and the Subsonic playlist calls. */
class FakeNavidrome {
  songs: { id: string; path: string }[] = [];
  /** Songs that appear only once a scan runs. */
  unscanned: { id: string; path: string }[] = [];
  playlists = new Map<string, { name: string; songs: string[]; owner?: string }>();
  calls: string[] = [];
  admin = true;
  private nextId = 1;

  constructor(
    readonly url: string,
    readonly password = "secret"
  ) {}

  handle(url: URL, init?: RequestInit): Response {
    const ok = (body: object = {}) =>
      Response.json({ "subsonic-response": { status: "ok", ...body } });
    if (url.pathname === "/auth/login") {
      const { password } = JSON.parse(String(init?.body));
      if (password !== this.password) return new Response("", { status: 401 });
      return Response.json({ token: "jwt", subsonicSalt: "salt", subsonicToken: "tok" });
    }
    if (url.pathname === "/api/song") {
      const start = Number(url.searchParams.get("_start"));
      return Response.json(this.songs.slice(start, Number(url.searchParams.get("_end"))));
    }
    const method = url.pathname.replace("/rest/", "");
    const form = init?.body as URLSearchParams;
    this.calls.push(method);
    switch (method) {
      case "getPlaylists":
        return ok({
          playlists: {
            playlist: [...this.playlists].map(([id, p]) => ({
              id,
              name: p.name,
              owner: p.owner,
              songCount: p.songs.length
            }))
          }
        });
      case "createPlaylist": {
        let id = form.get("playlistId");
        while (!id || (!form.has("playlistId") && this.playlists.has(id)))
          id = `pl${this.nextId++}`;
        const old = this.playlists.get(id);
        const songs = form.getAll("songId");
        this.playlists.set(id, {
          name: old?.name ?? form.get("name")!,
          songs: songs.length || !old ? songs : old.songs // as Navidrome 0.66 does
        });
        return ok({ playlist: { id } });
      }
      case "updatePlaylist": {
        const list = this.playlists.get(form.get("playlistId")!)!;
        list.name = form.get("name") ?? list.name;
        const gone = form.getAll("songIndexToRemove");
        list.songs = list.songs.filter((_, i) => !gone.includes(String(i)));
        return ok();
      }
      case "deletePlaylist":
        this.playlists.delete(form.get("id")!);
        return ok();
      case "startScan":
        if (!this.admin)
          return Response.json({
            "subsonic-response": { status: "failed", error: { message: "not authorized" } }
          });
        this.songs.push(...this.unscanned.splice(0));
        return ok({ scanStatus: { scanning: false } });
    }
    return new Response("", { status: 404 });
  }
}

const library = [
  { ID: "a", FolderPath: "D:\\Music\\House\\A.mp3" },
  { ID: "b", FolderPath: "D:\\Music\\House\\B.mp3" },
  { ID: "c", FolderPath: "D:\\Music\\Techno\\C.mp3" }
];

let servers: FakeNavidrome[];
let sets: InMemorySetRepository;
const services: NavidromeSyncService[] = [];

function makeService() {
  const service = new NavidromeSyncService({ getLibrary: async () => library } as never, sets);
  services.push(service);
  return service;
}

/** Waits for the sync the last change started. */
async function settled(service: NavidromeSyncService) {
  await vi.waitFor(() => expect(["synced", "error"]).toContain(service.getStatus().state));
  return service.getStatus();
}

function server(url: string, songs = ["/music/House/A.mp3", "/music/House/B.mp3"]) {
  const s = new FakeNavidrome(url);
  s.songs = songs.map((p, i) => ({ id: `s${i}`, path: p }));
  servers.push(s);
  return s;
}

const input = (s: FakeNavidrome, password = s.password) => ({
  url: s.url,
  username: "dj",
  password
});

beforeEach(() => {
  env.userData = fs.mkdtempSync(path.join(os.tmpdir(), "navidrome-"));
  env.encryption = true;
  env.key = "enc";
  env.testCopy = false;
  servers = [];
  sets = new InMemorySetRepository();
  sets.markImported(); // the rekordbox start-up passed
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const target = servers.find((s) => s.url === u.origin);
    if (!target) throw new Error("connect ECONNREFUSED");
    return target.handle(u, init);
  });
});

afterEach(() => {
  services.splice(0).forEach((s) => s.onModuleDestroy());
  vi.unstubAllGlobals();
  vi.useRealTimers();
  fs.rmSync(env.userData, { recursive: true, force: true });
});

describe("NavidromeSyncService", () => {
  it("is off without servers", () => {
    const service = makeService();
    service.request();
    expect(service.getStatus()).toMatchObject({ state: "off", servers: 0 });
  });

  it("makes one playlist per set, tracks in set order", async () => {
    const nd = server("http://nd1");
    const set = sets.create("Friday");
    sets.saveTracks(set.id, ["b", "a"]);
    const service = makeService();
    await service.saveServers([input(nd)]);

    expect(await settled(service)).toMatchObject({ state: "synced", skipped: 0, servers: 1 });
    expect([...nd.playlists.values()]).toEqual([
      { name: "LedRoom Sets / Friday", songs: ["s1", "s0"] }
    ]);
  });

  it("follows edits: same playlist updated and renamed, deleted with its set", async () => {
    const nd = server("http://nd1");
    const friday = sets.create("Friday");
    const saturday = sets.create("Saturday");
    sets.saveTracks(friday.id, ["a"]);
    nd.playlists.set("mine", { name: "My own", songs: ["s0"] });
    const service = makeService();
    await service.saveServers([input(nd)]);
    await settled(service);
    const fridayId = [...nd.playlists].find(([, p]) => p.name.endsWith("Friday"))![0];

    sets.rename(friday.id, "Friday late");
    sets.saveTracks(friday.id, ["a", "b"]);
    sets.delete(saturday.id);
    service.request(true);
    await settled(service);

    expect(Object.fromEntries(nd.playlists)).toEqual({
      [fridayId]: { name: "LedRoom Sets / Friday late", songs: ["s0", "s1"] },
      mine: { name: "My own", songs: ["s0"] }
    });
  });

  it("empties the playlist of an emptied set", async () => {
    const nd = server("http://nd1");
    const friday = sets.create("Friday");
    sets.saveTracks(friday.id, ["a", "b"]);
    const service = makeService();
    await service.saveServers([input(nd)]);
    await settled(service);
    sets.saveTracks(friday.id, []);
    service.request(true);
    await settled(service);
    expect([...nd.playlists.values()]).toEqual([{ name: "LedRoom Sets / Friday", songs: [] }]);
  });

  it("keeps the playlist of a set whose songs are only missing on the server", async () => {
    const nav = server("http://nav:4533");
    sets.saveTracks(sets.create("House").id, ["a"]);
    sets.saveTracks(sets.create("Techno").id, ["b"]);
    const service = makeService();
    await service.saveServers([input(nav)]);
    await settled(service);
    nav.songs = nav.songs.filter((s) => !s.path.endsWith("B.mp3"));
    service.request(true);
    expect((await settled(service)).skipped).toBe(1);
    const techno = [...nav.playlists.values()].find((p) => p.name.endsWith("Techno"));
    expect(techno?.songs).toEqual(["s1"]);
  });

  it("stops a sync under way when the plugin is switched off", async () => {
    const nav = server("http://nav:4533");
    sets.saveTracks(sets.create("House").id, ["a"]);
    const store = new InMemoryTimelineRepository();
    const service = new NavidromeSyncService(
      { getLibrary: async () => library } as never,
      sets,
      store
    );
    services.push(service);
    const handle = nav.handle.bind(nav);
    nav.handle = (url, init) => {
      if (url.pathname === "/api/song") {
        setPlugin(store, "navidrome", false);
        service.request(true);
      }
      return handle(url, init);
    };
    await service.saveServers([input(nav)]);
    await vi.waitFor(() => expect(nav.calls).toContain("getPlaylists"));
    await new Promise((r) => setTimeout(r, 30));
    expect(nav.playlists.size).toBe(0);
    expect(service.getStatus().state).toBe("off");
  });

  it("makes the playlist again when it was deleted on the server", async () => {
    const nd = server("http://nd1");
    sets.create("Friday");
    const service = makeService();
    await service.saveServers([input(nd)]);
    await settled(service);
    nd.playlists.clear();

    service.request(true);
    await settled(service);
    expect([...nd.playlists.values()].map((p) => p.name)).toEqual(["LedRoom Sets / Friday"]);
  });

  it("scans first when set tracks are missing, and counts what is still missing", async () => {
    const nd = server("http://nd1", ["/music/House/A.mp3"]);
    nd.unscanned = [{ id: "new", path: "/music/House/B.mp3" }];
    const set = sets.create("Friday");
    sets.saveTracks(set.id, ["a", "b", "c"]);
    const service = makeService();
    await service.saveServers([input(nd)]);

    expect(await settled(service)).toMatchObject({ state: "synced", skipped: 1 });
    expect(nd.calls).toContain("startScan");
    expect([...nd.playlists.values()][0].songs).toEqual(["s0", "new"]);
  });

  it("leaves the playlists alone when the server has none of the music", async () => {
    const s = server("http://a:4533");
    sets.saveTracks(sets.create("Warm").id, ["a", "b"]);
    const service = makeService();
    await service.saveServers([input(s)]);
    await settled(service);
    const before = [...s.playlists.values()].map((p) => p.songs);
    expect(before).toEqual([["s0", "s1"]]);
    s.songs = [];
    service.request(true);
    await vi.waitFor(() => expect(service.getStatus().state).toBe("error"));
    expect([...s.playlists.values()].map((p) => p.songs)).toEqual(before);
  });

  it("does not scan when every track is found", async () => {
    const nd = server("http://nd1");
    sets.saveTracks(sets.create("Friday").id, ["a"]);
    const service = makeService();
    await service.saveServers([input(nd)]);
    await settled(service);
    expect(nd.calls).not.toContain("startScan");
  });

  it("syncs without the new tracks when the account may not scan", async () => {
    const nd = server("http://nd1", ["/music/House/A.mp3"]);
    nd.admin = false;
    sets.saveTracks(sets.create("Friday").id, ["a", "c"]);
    const service = makeService();
    await service.saveServers([input(nd)]);

    expect(await settled(service)).toMatchObject({ state: "synced", skipped: 1 });
    expect([...nd.playlists.values()][0].songs).toEqual(["s0"]);
  });

  it("still syncs the other servers when one fails", async () => {
    const good = server("http://nd1");
    const bad = server("http://nd2");
    sets.create("Friday");
    const service = makeService();
    await service.saveServers([input(bad, "wrong"), input(good)]);

    const status = await settled(service);
    expect(status.state).toBe("error");
    expect(status.error).toBe("http://nd2: wrong username or password");
    expect(good.playlists.size).toBe(1);
  });

  it("reports an unreachable server", async () => {
    sets.create("Friday");
    const service = makeService();
    await service.saveServers([{ url: "http://offline", username: "dj", password: "x" }]);
    expect((await settled(service)).error).toContain("http://offline: connect ECONNREFUSED");
  });

  it("tries a failed sync again by itself, showing the failure until it went well", async () => {
    vi.useFakeTimers();
    sets.create("Friday");
    const service = makeService();
    await service.saveServers([{ url: "http://nd1", username: "dj", password: "secret" }]);
    await vi.advanceTimersByTimeAsync(10);
    expect(service.getStatus().state).toBe("error");
    const reach = globalThis.fetch;
    const during: string[] = [];
    vi.stubGlobal("fetch", (...args: Parameters<typeof fetch>) => {
      during.push(service.getStatus().state);
      return reach(...args);
    });
    await vi.advanceTimersByTimeAsync(6 * 60_000); // still away
    expect(during).toEqual(["error"]); // else the page would announce the failure every time
    const nd = server("http://nd1"); // back
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(service.getStatus()).toMatchObject({ state: "synced", error: null });
    expect(nd.playlists.size).toBe(1);
    const calls = nd.calls.length;
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(nd.calls.length).toBe(calls); // and then rests
  });

  it("scans once for tracks the server lacks, not at every retry", async () => {
    vi.useFakeTimers();
    const nd = server("http://nd1", []);
    const set = sets.create("Friday");
    sets.saveTracks(set.id, ["a"]);
    const service = makeService();
    await service.saveServers([input(nd)]);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(service.getStatus().state).toBe("error");
    expect(nd.calls.filter((c) => c === "startScan")).toHaveLength(1);
    service.request(); // an edit may bring new tracks
    await vi.advanceTimersByTimeAsync(3000);
    expect(nd.calls.filter((c) => c === "startScan")).toHaveLength(2);
  });

  it("waits while another rekordbox library was picked and is not settled", async () => {
    vi.useFakeTimers();
    const nd = server("http://nd1");
    sets.saveTracks(sets.create("Friday").id, ["a", "b"]);
    sets.saveLibrary(path.join(env.userData, "master.db"));
    const rekordbox = {
      databasePath: path.join(env.userData, "master.db"),
      getLibrary: vi.fn(async () => library)
    };
    const service = new NavidromeSyncService(rekordbox as never, sets);
    services.push(service);
    await service.saveServers([input(nd)]);
    await vi.advanceTimersByTimeAsync(10);
    const songs = () => [...nd.playlists.values()].map((p) => p.songs);
    expect(songs()).toEqual([["s0", "s1"]]);
    // an older copy, from before "b"
    rekordbox.databasePath = path.join(env.userData, "older.db");
    rekordbox.getLibrary.mockResolvedValue(library.slice(0, 1));
    service.request(true); // an edit, a restart
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(songs()).toEqual([["s0", "s1"]]);
    expect(service.getStatus().state).toBe("pending");
    sets.saveLibrary(rekordbox.databasePath); // the DJ chose
    await vi.advanceTimersByTimeAsync(3000);
    expect(service.getStatus().state).toBe("synced");
  });

  it("deletes no playlist while the sets are lost and not taken over again", async () => {
    const nd = server("http://nd1");
    sets.saveTracks(sets.create("Friday").id, ["a"]);
    const service = makeService();
    await service.saveServers([input(nd)]);
    await settled(service);
    sets = new InMemorySetRepository(); // "Start empty", rekordbox's database is locked
    const next = makeService();
    next.request(true);
    await settled(next);
    expect(nd.playlists.size).toBe(1);
  });

  it("does not try a refused password again until the server list is saved", async () => {
    vi.useFakeTimers();
    sets.create("Friday");
    server("http://nd1");
    const service = makeService();
    await service.saveServers([{ url: "http://nd1", username: "dj", password: "wrong" }]);
    await vi.advanceTimersByTimeAsync(10);
    expect(service.getStatus().error).toMatch(/wrong username or password/);
    const reach = vi.spyOn(globalThis, "fetch");
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(reach).not.toHaveBeenCalled(); // a server may lock out who keeps asking
    const [{ id }] = service.listServers();
    await service.saveServers([{ id, url: "http://nd1", username: "dj", password: "secret" }]);
    await vi.advanceTimersByTimeAsync(10);
    expect(service.getStatus().state).toBe("synced");
  });

  it("does not ask the server that refused again while another one is away", async () => {
    vi.useFakeTimers();
    sets.create("Friday");
    server("http://nd1"); // nd2 is away
    const service = makeService();
    await service.saveServers([
      { url: "http://nd1", username: "dj", password: "wrong" },
      { url: "http://nd2", username: "dj", password: "secret" }
    ]);
    await vi.advanceTimersByTimeAsync(10);
    const reach = vi.spyOn(globalThis, "fetch");
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    const asked = reach.mock.calls.map(([url]) => new URL(String(url)).host);
    expect(new Set(asked)).toEqual(new Set(["nd2"]));
    const nd2 = server("http://nd2"); // back
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(nd2.playlists.size).toBe(1);
    expect(service.getStatus()).toMatchObject({
      state: "error",
      error: "http://nd1: wrong username or password"
    });
    service.request(); // an edit asks all of them again
    reach.mockClear();
    await vi.advanceTimersByTimeAsync(3000);
    expect(reach.mock.calls.some(([url]) => String(url).startsWith("http://nd1"))).toBe(true);
  });

  it("saves passwords encrypted, never shows them, and keeps them when left empty", async () => {
    const nd = server("http://nd1");
    const service = makeService();
    const [saved] = await service.saveServers([input(nd)]);
    await settled(service);

    expect(saved).toEqual({ id: saved.id, url: "http://nd1", username: "dj", hasPassword: true });
    const file = fs.readFileSync(path.join(env.userData, "navidrome.json"), "utf8");
    expect(file).not.toContain('"secret"');

    await service.saveServers([{ ...input(nd, ""), id: saved.id }]);
    expect(await settled(service)).toMatchObject({ state: "synced" });
    expect(makeService().listServers()).toEqual([saved]);
  });

  it("takes over its playlist when the saved id is lost, never one of another user", async () => {
    const nd = server("http://nd1");
    nd.playlists.set("other", { name: "LedRoom Sets / Friday", songs: ["x"], owner: "someone" });
    nd.playlists.set("lost", { name: "LedRoom Sets / Friday", songs: ["x"], owner: "dj" });
    sets.saveTracks(sets.create("Friday").id, ["a"]);
    sets.saveTracks(sets.create("Friday").id, ["b"]); // same name: it gets a playlist of its own
    const service = makeService();
    await service.saveServers([input(nd)]);
    expect(await settled(service)).toMatchObject({ state: "synced" });
    expect(nd.playlists.size).toBe(3);
    expect(nd.playlists.get("other")!.songs).toEqual(["x"]);
    expect(nd.playlists.get("lost")!.songs).not.toEqual(["x"]);
  });

  it("doubles no playlist when the answer to making it got lost and its set was changed", async () => {
    const nas = server("http://nas:4533");
    const [renamed, deleted] = [sets.create("One"), sets.create("Two")];
    for (const s of [renamed, deleted]) sets.saveTracks(s.id, ["a"]);
    const real = globalThis.fetch;
    let lost = 0;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const answer = await real(url, init);
      const making = url.endsWith("/createPlaylist") && !(init?.body as FormData).has("playlistId");
      if (!making || lost++ > 1) return answer;
      throw new Error("The operation was aborted due to timeout");
    });
    const service = makeService();
    await service.saveServers([input(nas)]);
    expect((await settled(service)).state).toBe("error");
    service.request(true);
    await settled(service); // the other one
    expect(nas.playlists.size).toBe(2);
    sets.rename(renamed.id, "Three");
    sets.delete(deleted.id);
    service.request(true);
    expect((await settled(service)).state).toBe("synced");
    expect([...nas.playlists.values()]).toMatchObject([{ name: "LedRoom Sets / Three" }]);
  });

  it("a test copy of the app data never syncs", async () => {
    const nd = server("http://nd1");
    sets.saveTracks(sets.create("Friday").id, ["a"]);
    env.testCopy = true;
    const service = makeService();
    await service.saveServers([input(nd)]);
    await new Promise((res) => setTimeout(res, 50));
    expect(service.getStatus().state).toBe("off");
    expect(nd.calls).toEqual([]);
  });

  it("counts the same server with or without a trailing slash", async () => {
    const nd = server("http://nd1");
    sets.saveTracks(sets.create("Friday").id, ["a"]);
    const service = makeService();
    const [saved] = await service.saveServers([input(nd)]);
    await settled(service);
    const [playlistId] = [...nd.playlists.keys()];

    await service.saveServers([{ ...input(nd), id: saved.id, url: `${nd.url}/` }]);
    expect(await settled(service)).toMatchObject({ state: "synced" });
    expect([...nd.playlists.keys()]).toEqual([playlistId]);

    // and the other way round: saved with a slash, typed without one
    await service.saveServers([{ ...input(nd), id: saved.id, url: nd.url }]);
    expect(await settled(service)).toMatchObject({ state: "synced" });
    expect([...nd.playlists.keys()]).toEqual([playlistId]);
  });

  it("stays off when the last server is removed while a sync is queued", async () => {
    vi.useFakeTimers();
    const nd = server("http://nd1");
    sets.create("Friday");
    const service = makeService();
    await service.saveServers([input(nd)]);
    await vi.advanceTimersByTimeAsync(0); // request(true): the first sync runs at once
    expect(service.getStatus().state).toBe("synced");

    service.request(); // an edit queues a sync in 2 s
    await service.saveServers([]); // the last server is removed meanwhile
    expect(service.getStatus()).toMatchObject({ state: "off", servers: 0 });
    vi.advanceTimersByTime(3000);
    expect(service.getStatus()).toMatchObject({ state: "off" });
  });

  it("forgets the playlist ids when the server address changes", async () => {
    const nd1 = server("http://nd1");
    const nd2 = server("http://nd2");
    sets.create("Friday");
    const service = makeService();
    const [saved] = await service.saveServers([input(nd1)]);
    await settled(service);

    // nd2 has a playlist with the id nd1 gave: it must not be overwritten
    nd2.playlists.set("pl1", { name: "Not ours", songs: [] });
    await service.saveServers([{ ...input(nd2), id: saved.id }]);
    await settled(service);
    expect(nd2.playlists.get("pl1")).toEqual({ name: "Not ours", songs: [] });
    expect(nd2.playlists.size).toBe(2);
  });

  it("re-encrypts a saved password after the OS key rotated", async () => {
    const nd = server("http://nd1");
    const service = makeService();
    await service.saveServers([input(nd)]);
    await settled(service);

    env.key = "enc2";
    service.request(true);
    expect(await settled(service)).toMatchObject({ state: "synced" });
    const file = fs.readFileSync(path.join(env.userData, "navidrome.json"), "utf8");
    expect(file).toContain(Buffer.from("enc2:secret").toString("base64"));
  });

  it("asks for the password again when another computer encrypted it", async () => {
    vi.useFakeTimers();
    sets.create("Friday");
    const nd = server("http://nd1");
    env.key = "other-computer";
    const service = makeService();
    await service.saveServers([input(nd)]);
    await vi.advanceTimersByTimeAsync(10);
    expect(service.getStatus().error).toMatch(/type it again/);
    const decrypt = vi.spyOn(safeStorage, "decryptStringAsync");
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(decrypt).not.toHaveBeenCalled(); // trying again can't help

    env.key = "enc";
    const [{ id }] = service.listServers();
    await service.saveServers([{ ...input(nd), id }]);
    await vi.advanceTimersByTimeAsync(10);
    expect(service.getStatus().state).toBe("synced");
  });

  it("refuses to save a password without the OS key store", async () => {
    env.encryption = false;
    await expect(makeService().saveServers([input(server("http://nd1"))])).rejects.toThrow(
      /key store/
    );
  });

  it("keeps the servers in the app DB, moving navidrome.json in once", () => {
    const old = { id: "s1", url: "http://nd1", username: "dj", password: null };
    fs.writeFileSync(path.join(env.userData, "navidrome.json"), JSON.stringify({ servers: [old] }));
    const store = new InMemoryTimelineRepository();
    const service = new NavidromeSyncService(
      { getLibrary: async () => library } as never,
      sets,
      store
    );
    services.push(service);
    expect(service.listServers()).toEqual([
      { id: "s1", url: "http://nd1", username: "dj", hasPassword: false }
    ]);
    expect(store.getAppData("navidromeServers")).toEqual({ servers: [old] });

    // the DB wins from now on
    fs.writeFileSync(path.join(env.userData, "navidrome.json"), JSON.stringify({ servers: [] }));
    const again = new NavidromeSyncService(
      { getLibrary: async () => library } as never,
      sets,
      store
    );
    services.push(again);
    expect(again.listServers()).toHaveLength(1);
  });
});
