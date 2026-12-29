import fs from "fs";
import net from "net";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const paths = vi.hoisted(() => ({ userData: "", appPath: "" }));
const openPath = vi.hoisted(() => vi.fn(async () => ""));
vi.mock("electron", () => ({
  app: {
    getPath: () => paths.userData,
    getAppPath: () => paths.appPath,
    isPackaged: false
  },
  shell: { openPath }
}));

const { SongRequestService, SongRequestSettingsSchema } =
  await import("@backend/nest/features/song-request/song-request.service");
const { InMemoryTimelineRepository } =
  await import("@backend/nest/features/led/timeline.repository");

let root: string;
let port = 3940;
let service: InstanceType<typeof SongRequestService> | null = null;

/** A service with the old standalone server's files (.env, requests.json) in song-request/. */
function withLegacy(env: string, requests?: unknown[]) {
  const legacy = path.join(paths.appPath, "song-request");
  fs.mkdirSync(path.join(legacy, "web", "dist"), { recursive: true });
  fs.writeFileSync(path.join(legacy, "web", "dist", "index.html"), "guest");
  fs.writeFileSync(path.join(legacy, ".env"), env);
  if (requests) fs.writeFileSync(path.join(legacy, "requests.json"), JSON.stringify(requests));
}

const stored = () =>
  JSON.parse(fs.readFileSync(path.join(paths.userData, "song-request.json"), "utf8"));

// starting the real server takes over 5 s while the whole suite loads the machine (3 s alone)
describe("SongRequestService", { timeout: 20_000 }, () => {
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "song-request-svc-"));
    paths.userData = path.join(root, "userData");
    paths.appPath = path.join(root, "app");
    fs.mkdirSync(paths.appPath, { recursive: true });
    port += 2;
    // start() updates yt-dlp in the background: no real update (network) in tests
    vi.spyOn(SongRequestService.prototype, "updateYtdlp").mockResolvedValue({
      ok: true,
      output: "up to date"
    });
  });

  afterEach(async () => {
    await service?.stop();
    service = null;
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("marks a download played that was imported after the library was read", async () => {
    const file = path.join(root, "new.mp3");
    withLegacy(`OUT_DIR=${root}`, [
      { id: 1, source: "youtube", tag: "abc", url: "u", file, createdAt: "x", status: "done" }
    ]);
    const track = (id: string, filePath: string) => ({ id, filePath }) as never;
    const setBuilder = {
      getLibrary: async () => [track("1", "D:/a.mp3")],
      refresh: vi.fn(async () => [track("1", "D:/a.mp3"), track("2", file)])
    };
    let changed = () => undefined as void;
    const decks = {
      onChange: (cb: () => void) => ((changed = cb), () => undefined),
      getDecks: () => [{ songId: "2", playing: true, fader: 1 }, null]
    };
    const now = vi.spyOn(Date, "now");
    service = new SongRequestService(setBuilder as never, decks as never);
    await service.onModuleInit();
    await new Promise((r) => setTimeout(r, 0));
    for (let ms = 0; ms <= 31_000; ms += 500) {
      now.mockReturnValue(1_800_000_000_000 + ms);
      changed();
    }
    await new Promise((r) => setTimeout(r, 0));
    expect(setBuilder.refresh).toHaveBeenCalledTimes(1);
    expect(service.list().requests[0].played).toBe(true);
  });

  it("imports the old server's .env and request list once", async () => {
    withLegacy(
      [
        "# comment",
        "PARTY_KEY=old-key-123",
        `OUT_DIR=${path.join(root, "out")}`,
        `GUEST_PORT=${port}`,
        "TUNNEL=tailscale",
        "PUBLIC_URL=https://filled-by-start-ps1.ts.net",
        "RATE_MAX=7",
        "MAX_QUEUED=not-a-number",
        ""
      ].join("\n"),
      [
        {
          id: 3,
          source: "youtube",
          tag: "abc",
          url: "u",
          ip: "1.2.3.4",
          createdAt: "x",
          status: "done"
        }
      ]
    );
    service = new SongRequestService();
    const s = stored();
    expect(s.partyKey).toBe("old-key-123");
    expect(s.settings).toMatchObject({
      outDir: path.join(root, "out"),
      guestPort: port,
      tunnel: "tailscale",
      publicUrl: "", // start.ps1 wrote Tailscale's address; LEDroom finds it itself
      rateMax: 7,
      maxQueued: 20 // garbage: the default
    });
    expect(service.list().requests).toEqual([
      { id: 3, source: "youtube", tag: "abc", url: "u", createdAt: "x", status: "done" }
    ]);
    // a second start reads its own file, not the .env again
    fs.writeFileSync(path.join(paths.appPath, "song-request", ".env"), "PARTY_KEY=changed\n");
    expect(new SongRequestService()["stored"].partyKey).toBe("old-key-123");
  });

  it("starts, serves a QR code with the key, restarts on new settings and stops", async () => {
    withLegacy(
      `PARTY_KEY=k1\nTUNNEL=none\nGUEST_PORT=${port}\nOUT_DIR=${path.join(root, "out")}\n`
    );
    service = new SongRequestService();
    expect(await service.qr(null)).toBeNull(); // stopped
    await service.start();
    let st = await service.status();
    expect(st).toMatchObject({ running: true, error: null, guestPageBuilt: true });
    expect(st.tunnel).toMatchObject({ mode: "none", funnelOn: false, publicUrl: null });
    expect((await service.qr(null))?.svg).toMatch(/^<svg/);
    const r = await fetch(`http://127.0.0.1:${port}/?k=k1`, { redirect: "manual" });
    expect(r.status).toBe(302);

    await service.saveSettings({ guestPort: port + 1 });
    st = await service.status();
    expect(st.running).toBe(true);
    expect(st.lanUrl).toContain(`:${port + 1}`);
    expect(stored()).toMatchObject({ settings: { guestPort: port + 1 } });
    // the old port is free again
    await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow();

    await service.stop();
    expect((await service.status()).running).toBe(false);
  });

  it("asks for a show of a song picked from the library", async () => {
    withLegacy(
      `PARTY_KEY=k1\nTUNNEL=none\nGUEST_PORT=${port}\nOUT_DIR=${path.join(root, "out")}\n`
    );
    const track = { id: "42", title: "T", artist: "A", filePath: "D:/a.mp3" };
    const ask = vi.fn();
    const forget = vi.fn();
    service = new SongRequestService(
      { getLibrary: async () => [track] } as never,
      undefined,
      undefined,
      { ask, forget } as never
    );
    vi.spyOn(service["rekordbox"], "add").mockReturnValue(); // never the real rekordbox
    vi.spyOn(service["overlay"], "notify").mockReturnValue();
    await service.start();
    const page = await fetch(`http://127.0.0.1:${port}/?k=k1`, { redirect: "manual" });
    const cookie = page.headers.getSetCookie().map((c) => c.split(";")[0]).join("; "); // prettier-ignore
    const r = await fetch(`http://127.0.0.1:${port}/api/request`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ trackId: "42" })
    });
    expect(r.status).toBe(200);
    await vi.waitFor(() => expect(ask).toHaveBeenCalledWith("42"));
    service.hide(service.list().requests[0].id);
    expect(forget).toHaveBeenCalledWith("42");
  });

  it("knows a guest's download in rekordbox, also one taken off the list, and no other song", async () => {
    const request = { source: "youtube", tag: "yt", url: "", status: "done", createdAt: "x" };
    withLegacy(`OUT_DIR=${root}`, [
      { ...request, id: 1, hidden: true, file: "D:\\Req\\A [yt].m4a" }
    ]);
    const track = (id: string, filePath: string) => ({ id, title: "T", artist: "A", filePath });
    const old = [track("1", "D:/own.mp3")];
    const shows = { requested: async (_: string) => false };
    service = new SongRequestService(
      // the library read before the download came is kept until it is read again
      { getLibrary: async () => old, refresh: async () => [...old, track("2", "D:/Req/A [yt].m4a")] } as never,
      undefined,
      undefined,
      shows as never
    ); // prettier-ignore
    vi.spyOn(service, "start").mockResolvedValue(undefined as never);
    await service.onModuleInit();
    expect(await shows.requested("2")).toBe(true);
    expect(await shows.requested("1")).toBe(false);
  });

  it("keeps the show of tonight's request when last week's of the same song is removed", async () => {
    const pick = { source: "library", tag: "rb-42", url: "", status: "done", createdAt: "x" };
    withLegacy(`OUT_DIR=${root}`, [
      { ...pick, id: 1 },
      { ...pick, id: 2 }
    ]);
    const forget = vi.fn();
    service = new SongRequestService(undefined, undefined, undefined, { forget } as never);
    // the list of a running server, without its port
    const hidden = new Set<number>();
    const list = service.list().requests;
    service["server"] = {
      listRequests: () => ({ outDir: root, requests: list.filter((r) => !hidden.has(r.id)) }),
      hide: (id: number) => hidden.add(id),
      stop: async () => undefined
    } as never;
    await service.hide(1);
    expect(forget).not.toHaveBeenCalled();
    await service.hide(2);
    expect(forget).toHaveBeenCalledWith("42");
  });

  it("removes a request also while new settings restart the server", async () => {
    const done = { source: "youtube", tag: "abc", url: "u", createdAt: "x", status: "done" };
    withLegacy(`TUNNEL=none\nGUEST_PORT=${port}\nOUT_DIR=${path.join(root, "out")}\n`, [
      { id: 1, ...done },
      { id: 2, ...done, tag: "def" }
    ]);
    service = new SongRequestService();
    await service.start();
    const saving = service.saveSettings({ rateMax: 3 });
    while (service["server"]) await null;
    await Promise.all([service.hide(1), saving]);
    expect(service.list().requests.map((r) => r.id)).toEqual([2]);
  });

  it("still shows the tab when yt-dlp's file can't run", async () => {
    const broken = path.join(root, "yt-dlp.exe");
    fs.writeFileSync(broken, "");
    withLegacy(`TUNNEL=none\nOUT_DIR=${root}\nYTDLP=${broken}\n`);
    service = new SongRequestService();
    expect((await service.status()).ytdlp).toEqual({ path: broken, version: null });
  });

  it("says when the port is taken", async () => {
    withLegacy(`TUNNEL=none\nGUEST_PORT=${port}\nOUT_DIR=${path.join(root, "out")}\n`);
    const blocker = net.createServer().listen(port, "0.0.0.0");
    await new Promise((r) => blocker.once("listening", r));
    try {
      service = new SongRequestService();
      await expect(service.start()).rejects.toThrow(/already in use/);
      const st = await service.status();
      expect(st.running).toBe(false);
      expect(st.error).toMatch(`Port ${port} is already in use`);
    } finally {
      blocker.close();
    }
  });

  it("is back for the guests once a taken port was corrected", async () => {
    withLegacy(`TUNNEL=none\nGUEST_PORT=${port}\nOUT_DIR=${path.join(root, "out")}\n`);
    const blocker = net.createServer().listen(port + 1, "0.0.0.0");
    await new Promise((r) => blocker.once("listening", r));
    try {
      service = new SongRequestService();
      await service.start();
      await expect(service.saveSettings({ guestPort: port + 1 })).rejects.toThrow(/already in use/);
      await service.saveSettings({ guestPort: port });
      expect(await service.status()).toMatchObject({ running: true, error: null });
      // stopped by the DJ: a save leaves it so
      await service.stop();
      await service.saveSettings({ rateMax: 3 });
      expect((await service.status()).running).toBe(false);
    } finally {
      blocker.close();
    }
  });

  it("takes a pasted address for the QR code, and only a whole path as the folder", async () => {
    const guestHost = (typed: string) =>
      SongRequestSettingsSchema.parse({ guestHost: typed }).guestHost;
    expect(guestHost("http://192.168.1.5:3000/")).toBe("192.168.1.5");
    expect(guestHost("")).toBe("");
    withLegacy(`OUT_DIR=${root}\n`);
    service = new SongRequestService();
    const made = path.resolve("party-requests-test");
    try {
      await expect(service.saveSettings({ outDir: "party-requests-test" })).rejects.toThrow(
        /whole path/
      );
      expect(fs.existsSync(made)).toBe(false);
    } finally {
      fs.rmSync(made, { recursive: true, force: true });
    }
    expect(stored().settings.outDir).toBe(root);
  });

  it("makes a new key at the next start when rotated while stopped", async () => {
    withLegacy(
      `PARTY_KEY=k1\nTUNNEL=none\nGUEST_PORT=${port}\nOUT_DIR=${path.join(root, "out")}\n`
    );
    service = new SongRequestService();
    service.rotateKey();
    expect(stored().partyKey).toBe("");
    await service.start();
    expect(stored().partyKey).toMatch(/^[A-Za-z0-9_-]{16}$/);
  });

  it("takes the first settings from the old song-request/.env, not from LEDroom's .env", async () => {
    withLegacy(`PARTY_KEY=old\nRATE_MAX=3\nGUEST_PORT=4000\n`);
    fs.writeFileSync(
      path.join(paths.appPath, ".env"),
      ["SONG_REQUEST_PARTY_KEY=from-root", "SONG_REQUEST_GUEST_PORT=4100"].join("\n")
    );
    service = new SongRequestService();
    const s = stored();
    expect(s.partyKey).toBe("old");
    expect(s.settings).toMatchObject({ guestPort: 4000, rateMax: 3 });
  });

  it("opens the download folder, creating it", async () => {
    const out = path.join(root, "new-out");
    withLegacy(`OUT_DIR=${out}\n`);
    service = new SongRequestService();
    await service.openFolder();
    expect(fs.existsSync(out)).toBe(true);
    expect(openPath).toHaveBeenCalledWith(out);
  });

  describe("in the app DB", () => {
    it("moves song-request.json in once; an install from before counts as set up", () => {
      fs.mkdirSync(paths.userData, { recursive: true });
      const outDir = path.join(root, "old-out");
      fs.writeFileSync(
        path.join(paths.userData, "song-request.json"),
        JSON.stringify({ settings: { outDir }, partyKey: "k1" })
      );
      const store = new InMemoryTimelineRepository();
      expect(new SongRequestService(undefined, undefined, store).isSetUp()).toBe(true);
      expect(store.getAppData("songRequest")).toMatchObject({
        settings: { outDir },
        partyKey: "k1",
        setupDone: true
      });
      // the DB wins from now on; the JSON is only a backup
      fs.writeFileSync(
        path.join(paths.userData, "song-request.json"),
        JSON.stringify({ settings: {}, partyKey: "changed" })
      );
      expect(new SongRequestService(undefined, undefined, store)["stored"].partyKey).toBe("k1");
    });

    it("a fresh install is not set up until a download folder is saved", async () => {
      const store = new InMemoryTimelineRepository();
      service = new SongRequestService(undefined, undefined, store);
      expect(service.isSetUp()).toBe(false);
      const outDir = path.join(root, "downloads");
      await service.saveSettings({ outDir });
      expect(service.isSetUp()).toBe(true);
      expect(fs.existsSync(outDir)).toBe(true);
      expect(store.getAppData("songRequest")).toMatchObject({ settings: { outDir } });
      expect(fs.existsSync(path.join(paths.userData, "song-request.json"))).toBe(false);
    });

    it("refuses a download folder it can't create", async () => {
      const file = path.join(root, "a-file");
      fs.writeFileSync(file, "");
      service = new SongRequestService(undefined, undefined, new InMemoryTimelineRepository());
      await expect(service.saveSettings({ outDir: path.join(file, "sub") })).rejects.toThrow(
        /download folder/
      );
      expect(service.isSetUp()).toBe(false);
    });
  });
});
