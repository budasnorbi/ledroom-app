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

const { SongRequestService } =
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

describe("SongRequestService", () => {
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

  it("takes the first settings from SONG_REQUEST_* in LEDroom's .env, over the old .env", async () => {
    withLegacy(`PARTY_KEY=old\nRATE_MAX=3\nGUEST_PORT=4000\n`);
    fs.writeFileSync(
      path.join(paths.appPath, ".env"),
      [
        "MAIN_VITE_LLM_URL=http://x",
        "SONG_REQUEST_PARTY_KEY=from-root",
        "SONG_REQUEST_GUEST_PORT=4100",
        "SONG_REQUEST_TUNNEL=none",
        "SONG_REQUEST_PUBLIC_URL=https://tunnel.example.com",
        "SONG_REQUEST_YTDLP=",
        "RATE_MAX=99" // no prefix: not a song request setting
      ].join("\n")
    );
    service = new SongRequestService();
    const s = stored();
    expect(s.partyKey).toBe("from-root");
    expect(s.settings).toMatchObject({
      guestPort: 4100,
      rateMax: 3, // from the old .env, the root has none
      tunnel: "none",
      ytdlp: "yt-dlp" // empty = default
    });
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
