import fs from "fs";
import type { Server } from "http";
import type { AddressInfo } from "net";
import os from "os";
import path from "path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ userData: "" }));
vi.mock("electron", () => ({
  app: { getPath: () => env.userData, isPackaged: false, commandLine: { hasSwitch: () => false } },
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
import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { SqliteTimelineRepository } from "@backend/nest/features/led/timeline.sqlite";
import { NasSyncService } from "@backend/nest/features/nas-sync/nas-sync.service";
import { SqliteSetRepository } from "@backend/nest/features/set-builder/set.repository";
// @ts-expect-error plain JavaScript: it runs on the NAS as it is
import { createHub, openHub, restoreVersion } from "../../sync-hub/server.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-nas-"));
const PASSWORD = "a long password";
let n = 0;
let server: Server;
let hub: { prepare(sql: string): { all(...v: unknown[]): Record<string, unknown>[] } };
let url = "";
const services: NasSyncService[] = [];

beforeEach(async () => {
  hub = openHub(path.join(root, `hub${n++}.db`));
  server = createHub(hub, PASSWORD, path.join(root, `files${n++}`));
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", res));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => {
  for (const s of services.splice(0)) s.onModuleDestroy();
  server.closeAllConnections();
  server.close();
});
afterAll(() => {
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    // still locked on Windows
  }
});

const region = (id: string, startMs = 0, fx = 1, fxName = "Blink") => ({
  id,
  songId: "s",
  label: "Drop",
  startMs,
  endMs: startMs + 1000,
  effect: { ...DEFAULT_WLED_EFFECT, fx, fxName }
});
const strip = (host: string, name = "Left") => ({
  id: "d1",
  name,
  host,
  mac: "aa",
  latencyMs: 0,
  idle: "off" as const,
  x: null,
  y: null,
  rotation: 0
});

/** A computer with LEDroom: its app's own database connection, and the sync. */
function computer(dir = path.join(root, `pc${n++}`)) {
  fs.mkdirSync(dir, { recursive: true });
  env.userData = dir;
  const repo = SqliteTimelineRepository.tryOpen(path.join(dir, SHOWS_DB))!;
  const sets = SqliteSetRepository.tryOpen(path.join(dir, SETS_DB))!;
  const live = { playing: false, dj: false };
  const shown: (string | undefined)[] = [];
  const service = new NasSyncService(
    {
      namedRegion: (r: unknown) => r,
      takeOutsideShow: (id?: string) => shown.push(id),
      takeOutsideSetup: () => shown.push("setup")
    } as never,
    { isPlaying: () => live.playing } as never,
    { isEnabled: () => live.dj } as never,
    { create: () => createBackup(dir) } as never,
    repo,
    { changedOutside: () => shown.push("sets") } as never,
    { reset: () => undefined } as never
  );
  services.push(service);
  const here = <T>(fn: () => T) => ((env.userData = dir), fn());
  return {
    dir,
    repo,
    sets,
    live,
    set: (name: string) => {
      const found = sets.list().filter((s) => s.name === name);
      expect(found.length).toBeLessThan(2);
      return found.length ? sets.get(found[0].id)! : null;
    },
    shown,
    starts: () => (repo.listRegions("s") as { startMs: number }[]).map((r) => r.startMs),
    status: () => here(() => service.status()),
    sync: async () => {
      await here(() => service.sync());
      expect(service.status().error).toBeNull();
    },
    trySync: () => here(() => service.sync()),
    conflicts: () => service.status().conflicts,
    resolve: (keep: "mine" | "theirs") => here(() => service.resolve("s", keep)),
    async connect(keep?: "nas" | "mine") {
      const answer = await here(() => service.connect({ url, password: PASSWORD, keep }));
      if (!answer.has) await vi.waitFor(() => expect(service.status().state).toBe("synced"));
      return answer;
    },
    disconnect: () => here(() => service.disconnect()),
    /** As when LEDroom quits: Windows moves no open database. */
    quit() {
      const { docs } = service as unknown as { docs: { db: unknown }[] | null };
      for (const { db } of [repo, sets, ...(docs ?? [])]) (db as { close(): void }).close();
    }
  };
}
/** Two computers in step, with a show of the song "s". */
async function pair() {
  const [windows, mac] = [computer(), computer()];
  windows.repo.upsertRegion(region("r1", 100));
  await windows.connect();
  await mac.connect("nas");
  expect(mac.starts()).toEqual([100]);
  return { windows, mac };
}
const versions = () => hub.prepare("SELECT rev, key FROM versions ORDER BY rev").all();

describe("NAS sync", () => {
  it("asks whose shows count when the NAS has some, and backs up before it replaces any", async () => {
    const [windows, mac] = [computer(), computer()];
    windows.repo.replaceRegions("s", [region("r1", 100), region("r2", 5000)]);
    const settings = { songId: "s", review: "edited" as const, fromNewer: 1 };
    windows.repo.saveSongSettings(settings);
    windows.repo.saveAppData("folders", { rekordboxDir: "C:\\rekordbox" });
    windows.repo.saveSongData("offMarks", "s", [{ ms: 1 }]);
    expect(await windows.connect()).toEqual({ has: null });

    mac.repo.upsertRegion(region("stale", 700));
    mac.repo.upsertRegion({ ...region("only", 0), songId: "mac only" });
    expect((await mac.connect()).has).toMatchObject({ songs: 1 });
    expect(mac.starts()).toEqual([700]);
    expect(mac.status().state).toBe("off");
    await mac.connect("nas");
    expect(mac.starts()).toEqual([100, 5000]);
    expect(mac.repo.getSongSettings("s")).toEqual(settings);
    expect(mac.repo.getSongData("offMarks", "s")).toEqual([{ ms: 1 }]);
    expect(mac.repo.getAppData("folders")).toBeNull(); // this computer's own
    expect(listBackups(mac.dir)[0].songs).toBe(2);
    await windows.sync();
    expect(windows.repo.countRegionsBySong()).toEqual({ s: 2, "mac only": 1 });
  });

  it("sends edits, deletes and a cleared show both ways, and nothing when nothing changed", async () => {
    const { windows, mac } = await pair();
    mac.repo.upsertRegion(region("r1", 300));
    mac.repo.upsertRegion(region("r2", 5000));
    await mac.sync();
    await windows.sync();
    expect(windows.starts()).toEqual([300, 5000]);
    expect(windows.shown).toEqual(["sets", "s"]); // "sets": from connecting
    windows.repo.clearSong("s");
    await windows.sync();
    await mac.sync();
    expect(mac.starts()).toEqual([]);
    const before = versions().length;
    for (const c of [windows, mac, windows, mac]) await c.sync();
    expect(versions()).toHaveLength(before);
  });

  it("does not take the effect numbers, addresses and stage a computer uses itself for edits", async () => {
    const { windows, mac } = await pair();
    const stage = (id: string) => ({
      id,
      name: id,
      deviceIds: ["d1"],
      placements: {},
      objects: []
    });
    windows.repo.upsertDevice(strip("10.0.0.5"));
    const stages = { groups: [], stages: [stage("home"), stage("club")] };
    windows.repo.saveAppData("stages", { activeId: "home", ...stages });
    await windows.sync();
    await mac.sync();
    expect(mac.shown).toContain("setup");
    const before = versions().length;
    mac.repo.upsertDevice(strip("192.168.1.9"));
    mac.repo.saveAppData("stages", { activeId: "club", ...stages });
    mac.repo.upsertRegion(region("r1", 100, 7));
    expect(mac.status().waiting).toBe(0);
    await mac.sync();
    expect(versions()).toHaveLength(before);
    // a real edit of the strip and another effect still count, and keep what is the Mac's own
    windows.repo.upsertDevice(strip("10.0.0.5", "Right"));
    windows.repo.upsertRegion(region("r1", 100, 2, "Wipe"));
    await windows.sync();
    await mac.sync();
    expect(mac.repo.listDevices()).toMatchObject([{ name: "Right", host: "192.168.1.9" }]);
    expect(mac.repo.getAppData("stages")).toMatchObject({ activeId: "club" });
    expect(mac.repo.getRegion("r1")).toMatchObject({ effect: { fxName: "Wipe" } });
  });

  it("changed on both: nothing is replaced until the DJ picks; the NAS can bring the other back", async () => {
    const { windows, mac } = await pair();
    windows.repo.upsertRegion(region("r1", 200));
    mac.repo.upsertRegion(region("r1", 300));
    mac.repo.upsertRegion(region("r2", 900));
    mac.repo.deleteRegion("r2");
    await windows.sync();
    const rev = versions().at(-1)!.rev;
    await mac.sync();
    await mac.sync();
    await windows.sync();
    expect(mac.conflicts()).toEqual([{ songId: "s", rev, mine: 1, theirs: 1 }]);
    expect(windows.conflicts()).toEqual([]);
    expect([windows.starts(), mac.starts()]).toEqual([[200], [300]]);
    await mac.resolve("mine");
    expect(mac.conflicts()).toEqual([]);
    await windows.sync();
    expect([windows.starts(), mac.starts()]).toEqual([[300], [300]]);
    restoreVersion(hub, rev);
    await windows.sync();
    await mac.sync();
    expect([windows.starts(), mac.starts()]).toEqual([[200], [200]]);
  });

  it("changed on both: the other's version can be taken, this one's goes to the backups", async () => {
    const { windows, mac } = await pair();
    windows.repo.upsertRegion(region("r1", 200));
    windows.repo.saveSongSettings({ songId: "s", review: "approved" });
    mac.repo.upsertRegion(region("r1", 300)); // an edit that is not approved is one too
    await windows.sync();
    await mac.sync();
    expect(mac.starts()).toEqual([300]);
    const before = listBackups(mac.dir).length;
    await mac.resolve("theirs");
    expect(mac.starts()).toEqual([200]);
    expect(mac.shown).toContain("s");
    expect(mac.conflicts()).toEqual([]);
    expect(mac.status().waiting).toBe(0);
    expect(listBackups(mac.dir).length).toBe(before + 1);
  });

  it("changed on both: asks again when the other changed once more before the pick", async () => {
    const { windows, mac } = await pair();
    windows.repo.upsertRegion(region("r1", 200));
    mac.repo.upsertRegion(region("r1", 300));
    await windows.sync();
    await mac.sync();
    windows.repo.upsertRegion(region("r1", 250));
    await windows.sync();
    await mac.resolve("theirs");
    expect(mac.starts()).toEqual([300]);
    expect(mac.conflicts()).toHaveLength(1);
    await mac.resolve("theirs");
    expect(mac.starts()).toEqual([250]);
  });

  it("changed on both to the same: nothing to ask", async () => {
    const { windows, mac } = await pair();
    for (const { repo } of [windows, mac]) repo.upsertRegion(region("r1", 200));
    await windows.sync();
    await mac.sync();
    expect(mac.conflicts()).toEqual([]);
    expect(mac.status().waiting).toBe(0);
  });

  it("a new song's show made on both is not asked about; a DJ's is not lost to a generated one", async () => {
    const { windows, mac } = await pair();
    windows.repo.upsertRegion({ ...region("n1", 200), songId: "new" });
    windows.repo.saveSongSettings({ songId: "new", review: "approved" });
    mac.repo.upsertRegion({ ...region("n2", 900), songId: "new" });
    await windows.sync();
    await mac.sync();
    expect(mac.conflicts()).toEqual([]);
    expect(mac.repo.listRegions("new")).toMatchObject([{ startMs: 200 }]);
  });

  it("a new song's show the DJ made on both is asked about: neither is lost", async () => {
    const { windows, mac } = await pair();
    for (const [pc, startMs] of [
      [windows, 200],
      [mac, 900]
    ] as const) {
      pc.repo.upsertRegion({ ...region(`n${startMs}`, startMs), songId: "new" });
      pc.repo.saveSongSettings({ songId: "new", review: "edited" });
    }
    await windows.sync();
    await mac.sync();
    expect(mac.conflicts()).toMatchObject([{ songId: "new", mine: 1, theirs: 1 }]);
    await windows.sync();
    expect(windows.repo.listRegions("new")).toMatchObject([{ startMs: 200 }]);
    expect(mac.repo.listRegions("new")).toMatchObject([{ startMs: 900 }]);
  });

  it("an edit made while the show is on its way from the NAS is kept", async () => {
    const { windows, mac } = await pair();
    windows.repo.upsertRegion(region("r1", 200));
    await windows.sync();
    const real = fetch;
    vi.stubGlobal("fetch", async (to: string, init: RequestInit) => {
      const res = await real(to, init);
      if (to.includes("/docs/song")) {
        vi.unstubAllGlobals();
        mac.repo.upsertRegion(region("r1", 300));
      }
      return res;
    });
    await mac.sync();
    expect(mac.starts()).toEqual([300]);
    await mac.sync();
    await mac.resolve("mine");
    await windows.sync();
    expect(windows.starts()).toEqual([300]);
  });

  it("an edit made while the show is being sent goes with the next sync", async () => {
    const { windows, mac } = await pair();
    windows.repo.upsertRegion(region("r1", 200));
    const real = fetch;
    vi.stubGlobal("fetch", async (to: string, init: RequestInit) => {
      const res = await real(to, init);
      if (init.method === "PUT") {
        vi.unstubAllGlobals();
        windows.repo.upsertRegion(region("r1", 300));
      }
      return res;
    });
    await windows.sync();
    expect(windows.status().waiting).toBe(1);
    await windows.sync();
    await mac.sync();
    expect(mac.starts()).toEqual([300]);
  });

  it("a send whose answer got lost is no change made on another computer", async () => {
    const { windows, mac } = await pair();
    windows.repo.upsertRegion(region("r1", 200));
    const real = fetch;
    vi.stubGlobal("fetch", async (to: string, init: RequestInit) => {
      const res = await real(to, init);
      if (init.method !== "PUT") return res;
      vi.unstubAllGlobals();
      throw new Error("connection lost");
    });
    await windows.trySync();
    expect(windows.status().error).toContain("No answer");
    windows.repo.upsertRegion(region("r1", 300));
    await windows.sync();
    expect(windows.conflicts()).toEqual([]);
    expect(windows.status().waiting).toBe(0);
    await mac.sync();
    expect(mac.starts()).toEqual([300]);
  });

  it("leaves everything alone while music plays or in DJ mode, also what was on its way", async () => {
    const { windows, mac } = await pair();
    windows.repo.upsertRegion(region("r1", 200));
    await windows.sync();
    for (const live of ["playing", "dj"] as const) {
      mac.live[live] = true;
      await mac.sync();
      expect(mac.status().state).toBe("paused");
      expect(mac.starts()).toEqual([100]);
      mac.live[live] = false;
    }
    const real = fetch;
    vi.stubGlobal("fetch", async (to: string, init: RequestInit) => {
      mac.live.playing = to.includes("/docs/song");
      return real(to, init);
    });
    await mac.sync();
    vi.unstubAllGlobals();
    expect(mac.starts()).toEqual([100]);
    mac.live.playing = false;
    await mac.sync();
    expect(mac.starts()).toEqual([200]);
  });

  it("a restored backup is not undone by the NAS: the DJ is asked again", async () => {
    const { windows, mac } = await pair();
    await createBackup(windows.dir);
    windows.repo.upsertRegion(region("r1", 900));
    await windows.sync();
    requestRestore(windows.dir, listBackups(windows.dir)[0].name, false);
    windows.quit();
    applyRestore(windows.dir);
    const restored = computer(windows.dir);
    await restored.trySync();
    expect(restored.starts()).toEqual([100]);
    expect(restored.status()).toMatchObject({ state: "choose", url });
    await restored.connect("mine");
    await mac.sync();
    expect(mac.starts()).toEqual([100]);
  });

  it("a show this LEDroom cannot read is reported, holds up no other and changes nothing", async () => {
    const { windows, mac } = await pair();
    const newer = { ...region("r1", 200), endMs: "later" };
    windows.repo.upsertRegion({ ...region("t1", 400), songId: "z" });
    await windows.sync();
    const body = await new Response(
      new Blob([JSON.stringify({ regions: [newer], settings: { songId: "s" } })])
        .stream()
        .pipeThrough(new CompressionStream("gzip"))
    ).arrayBuffer();
    const { rev } = versions().find((v) => v.key === "song:s")!;
    const put = await fetch(`${url}/docs/song%3As?base=${rev}&source=x`, {
      method: "PUT",
      headers: { authorization: `Bearer ${PASSWORD}`, "content-encoding": "gzip" },
      body
    });
    expect(put.status).toBe(200);
    await mac.trySync();
    expect(mac.status()).toMatchObject({ state: "error", error: expect.stringMatching(/^1 show/) });
    expect(mac.starts()).toEqual([100]);
    expect(mac.repo.listRegions("z")).toHaveLength(1);
  });

  it("refuses a wrong password, an old base and another hub at the same address", async () => {
    const { windows } = await pair();
    const res = await fetch(`${url}/docs`, { headers: { authorization: "Bearer wrong" } });
    expect(res.status).toBe(401);
    const old = await fetch(`${url}/docs/song%3As?base=0&source=x`, {
      method: "PUT",
      headers: { authorization: `Bearer ${PASSWORD}`, "content-encoding": "gzip" },
      body: "x"
    });
    expect(old.status).toBe(409);
    const { port } = server.address() as AddressInfo;
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    server = createHub(
      openHub(path.join(root, `hub${n++}.db`)),
      PASSWORD,
      path.join(root, `files${n++}`)
    );
    await new Promise<void>((done) => server.listen(port, "127.0.0.1", done));
    await windows.trySync(); // may still find the closed connection
    await windows.trySync();
    expect(windows.status().error).toMatch(/set up anew/);
    expect(windows.starts()).toEqual([100]);
  });

  it("DJ sets: tracks, name, energy curve and deletes go both ways", async () => {
    const { windows, mac } = await pair();
    const { id } = windows.sets.create("Friday", 5);
    windows.sets.saveTracks(id, ["a", "b"]);
    windows.sets.saveTarget(id, [3, null]);
    await windows.sync();
    await mac.sync();
    const friday = { id, name: "Friday", createdAt: 5, trackIds: ["a", "b"], target: [3, null] };
    expect(mac.set("Friday")).toEqual(friday);
    expect(mac.shown).toContain("sets");
    expect(mac.sets.imported()).toBe(true);
    // no rekordbox here had these songs yet: they are not taken for deleted ones
    expect(mac.sets.syncedTracks()).toEqual({ [id]: [] });
    mac.sets.savePlaylistIds({ [id]: "mac playlist" });
    mac.sets.rename(id, "Saturday");
    mac.sets.saveTracks(id, ["b"]);
    await mac.sync();
    await windows.sync();
    expect(windows.set("Saturday")?.trackIds).toEqual(["b"]);
    expect(windows.sets.playlistIds()).toEqual({});
    windows.sets.delete(id);
    await windows.sync();
    await mac.sync();
    expect(mac.sets.list()).toEqual([]);
    expect(mac.sets.removedPlaylistIds()).toEqual(["mac playlist"]);
  });

  it("DJ sets both took over from the same rekordbox playlists become one", async () => {
    const [windows, mac] = [computer(), computer()];
    windows.sets.saveTracks(windows.sets.create("Friday").id, ["a", "b"]);
    windows.sets.create("Only Windows");
    const own = mac.sets.create("Friday").id;
    mac.sets.saveTracks(own, ["a"]);
    mac.sets.savePlaylistIds({ [own]: "p1" });
    mac.sets.create("Only Mac");
    await windows.connect();
    await mac.connect("nas");
    await windows.sync();
    const names = ["Friday", "Only Mac", "Only Windows"];
    for (const c of [windows, mac]) {
      expect(c.sets.list().map((s) => s.name).sort()).toEqual(names); // prettier-ignore
      expect(c.set("Friday")?.trackIds).toEqual(["a", "b"]);
    }
    expect(mac.sets.playlistIds()).toEqual({ [windows.set("Friday")!.id]: "p1" });
    expect(mac.sets.removedPlaylistIds()).toEqual([]);
  });

  it("disconnected, it counts and sends nothing more", async () => {
    const { windows } = await pair();
    const before = versions().length;
    windows.disconnect();
    windows.repo.upsertRegion(region("r1", 900));
    await windows.sync();
    expect(versions()).toHaveLength(before);
    expect(windows.status()).toMatchObject({ state: "off", waiting: 0 });
  });
});
