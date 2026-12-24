import { EventEmitter } from "events";
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const paths = vi.hoisted(() => ({ userData: "", appPath: "" }));
/** A fake StemMixer: never the real pipe. */
const stem = vi.hoisted(() => ({ up: true, added: [] as string[] }));

vi.mock("electron", () => ({
  app: {
    getPath: () => paths.userData,
    getAppPath: () => paths.appPath,
    isPackaged: false
  },
  shell: { openPath: async () => "" }
}));
vi.mock("net", async (original) => {
  const real = await original<typeof import("net")>();
  const connect = () => {
    const sock = new EventEmitter() as EventEmitter & Record<string, unknown>;
    sock.setEncoding = () => sock;
    sock.end = () => sock;
    sock.destroy = () => sock;
    sock.write = (line: string) => {
      if (line.startsWith("ADD")) stem.added.push(line.trim().split("\t")[1]);
      setImmediate(() =>
        sock.emit("data", line === "PING\n" ? "OK StemMixer 7.2.20\n" : "OK 1 0\n")
      );
      return true;
    };
    setImmediate(() =>
      stem.up
        ? sock.emit("connect")
        : sock.emit("error", Object.assign(new Error("closed"), { code: "ENOENT" }))
    );
    return sock;
  };
  return { ...real, connect, default: { ...real, connect } };
});

const { SongRequestService } =
  await import("@backend/nest/features/song-request/song-request.service");
const { RekordboxPlaylist } =
  await import("@backend/nest/features/song-request/rekordbox-playlist");
const { searchArgs } = await import("@backend/nest/features/song-request/sources");

const VIDEO = "dQw4w9WgXcQ";
const realFetch = globalThis.fetch;
let root: string;
let port = 4720;
let service: InstanceType<typeof SongRequestService> | null = null;

const library = [
  {
    id: "7",
    title: "Levels",
    artist: "Avicii",
    camelot: null,
    bpm: 126,
    filePath: "D:/Music/Levels.mp3"
  }
];
const newService = () =>
  new SongRequestService({
    getLibrary: async () => library,
    refresh: async () => library
  } as never);

/** A new guest scans the code and sends a request. */
async function guestSends(body: object): Promise<string> {
  const key = JSON.parse(
    fs.readFileSync(path.join(paths.userData, "song-request.json"), "utf8")
  ).partyKey;
  const base = `http://127.0.0.1:${port}`;
  const scan = await realFetch(`${base}/?k=${key}`, { redirect: "manual" });
  const cookie = scan.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const r = await realFetch(`${base}/api/request`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  return ((await r.json()) as { message: string }).message;
}

describe("a guest's evening", { timeout: 40_000 }, () => {
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "guests-"));
    paths.userData = path.join(root, "userData");
    paths.appPath = path.join(root, "app");
    const legacy = path.join(paths.appPath, "song-request");
    fs.mkdirSync(path.join(legacy, "web", "dist"), { recursive: true });
    fs.writeFileSync(path.join(legacy, "web", "dist", "index.html"), "guest");
    port += 2;
    fs.writeFileSync(
      path.join(legacy, ".env"),
      `OUT_DIR=${path.join(root, "out")}\nTUNNEL=none\nGUEST_PORT=${port}`
    );
    stem.up = true;
    stem.added = [];
    vi.spyOn(SongRequestService.prototype, "updateYtdlp").mockResolvedValue({
      ok: true,
      output: ""
    });
    vi.stubGlobal("fetch", async () =>
      Response.json({ title: "Some Song (Official Video)", author_name: "Someone" })
    );
  });
  afterEach(async () => {
    await service?.stop();
    service = null;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("control: a library pick reaches the playlist", async () => {
    service = newService();
    await service.start();
    await guestSends({ trackId: "7" });
    await vi.waitFor(() => expect(stem.added).toEqual(["D:/Music/Levels.mp3"]));
  });

  it("a pick waiting for rekordbox survives a LEDroom restart", async () => {
    stem.up = false;
    service = newService();
    await service.start();
    await guestSends({ trackId: "7" });
    await new Promise((r) => setTimeout(r, 4000)); // every quick try failed: it waits now
    await service.onModuleDestroy();
    // the old process is gone, its timers with it
    clearTimeout(
      (service as unknown as { rekordbox: { retryTimer?: NodeJS.Timeout } }).rekordbox.retryTimer
    );

    service = newService();
    await service.start();
    stem.up = true;
    expect(service.list().requests[0]).toMatchObject({ status: "done", source: "library" });
    await vi.waitFor(() => expect(stem.added).toEqual(["D:/Music/Levels.mp3"]), 15_000);
  });

  it("a link downloaded at an earlier party reaches the playlist again", async () => {
    const file = path.join(root, "out", `Some Song [${VIDEO}].m4a`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "audio"); // StemMixer's watch folder imported it back then
    service = newService();
    await service.start();
    expect(await guestSends({ url: `https://youtu.be/${VIDEO}` })).toBe(
      "The DJ already has this one!"
    );
    await vi.waitFor(() => expect(stem.added).toEqual([file]), 3000);
  });

  it("a pick of the next night goes in again when LEDroom was never closed", async () => {
    service = newService();
    await service.start();
    await guestSends({ trackId: "7" });
    await vi.waitFor(() => expect(stem.added).toHaveLength(1));
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 20 * 3600_000);
    expect(await guestSends({ trackId: "7" })).toBe("Got it! The DJ has your song.");
    await vi.waitFor(() => expect(stem.added).toHaveLength(2), 3000);
  });
});

describe("Party Requests queue", () => {
  const make = (send: (line: string) => Promise<string>) =>
    new RekordboxPlaylist({
      load: () => ({ enabled: true, playlist: "Party Requests" }),
      save: () => undefined,
      report: () => undefined,
      log: () => undefined,
      retryMs: 20,
      send
    });

  it("a song asked for again after the DJ hid the first request still goes in", async () => {
    const sent: string[] = [];
    let release = () => undefined as void;
    const gate = new Promise<void>((r) => (release = r));
    const rb = make(async (line) => {
      if (line.includes("slow")) await gate;
      sent.push(line.split("\t")[1]);
      return "OK 1 0";
    });
    rb.add(1, "D:/slow.mp3"); // rekordbox is importing
    rb.add(2, "D:/a.mp3");
    rb.forget(2); // hidden
    rb.add(3, "D:/a.mp3"); // the next guest
    release();
    await rb.idle();
    expect(sent).toEqual(["D:/slow.mp3", "D:/a.mp3"]);
  });

  it("a pick made while Library Protection was on goes in once it is off", async () => {
    let locked = true;
    let added = 0;
    const rb = make(async (line) => {
      if (line === "PING") return "OK StemMixer 7.2.20";
      if (locked) return "ERR library protection is on";
      added++;
      return "OK 1 0";
    });
    rb.add(1, "D:/a.mp3");
    await rb.idle();
    locked = false;
    await new Promise((r) => setTimeout(r, 200));
    await rb.idle();
    expect(added).toBe(1);
  });
});

it("a Spotify link to a remix does not take the original's extended mix", () => {
  const { args } = searchArgs(
    { title: "Levels - Skrillex Remix", artists: ["Avicii"], durationSec: 280 },
    600
  );
  const video = { title: "Avicii - Levels (Original Mix)", duration: 339 };
  const passes = (filter: string) =>
    filter.split(" & ").every((part) => {
      const re = /^title(!?)~='\(\?i\)(.*)'$/.exec(part);
      if (re) return new RegExp(re[2], "i").test(video.title) !== (re[1] === "!");
      const d = /^duration([<>])(\d+)$/.exec(part)!;
      return d[1] === "<" ? video.duration < +d[2] : video.duration > +d[2];
    });
  expect(passes(args[1]) || passes(args[3])).toBe(false);
});
