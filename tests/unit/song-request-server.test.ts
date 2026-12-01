import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  RequestAlert,
  SongCatalog,
  SongRequestServer,
  SongRequestSettings
} from "song-request";

// song-request/server.js is CommonJS (run by the Electron main process)
const { createSongRequestServer } = createRequire(import.meta.url)(
  "song-request"
) as typeof import("song-request");

// Network-free: only YouTube links (parsed from the URL alone) and files that are
// already in the download folder; a "yt-dlp" that is really node fails at once.
const VIDEO = "dQw4w9WgXcQ";
const LINK = `https://www.youtube.com/watch?v=${VIDEO}`;

let dir: string;
let port = 3990;
let server: SongRequestServer | null = null;
let key = "";

function make(
  over: Partial<SongRequestSettings> = {},
  partyKey = "",
  catalog?: SongCatalog,
  onRequest?: (alert: RequestAlert) => void,
  onVote?: (vote: { id: number; votes: number }) => void
) {
  key = partyKey;
  server = createSongRequestServer({
    settings: { guestPort: port, outDir: path.join(dir, "out"), ...over },
    partyKey,
    onPartyKey: (k) => (key = k),
    dataFile: path.join(dir, "requests.json"),
    webDist: path.join(dir, "web"),
    log: () => undefined,
    catalog,
    onRequest,
    onVote
  });
  return server;
}

const base = () => `http://127.0.0.1:${port}`;

/** The party cookie a guest gets from the QR link. */
async function cookie(): Promise<string> {
  const r = await fetch(`${base()}/?k=${key}`, { redirect: "manual" });
  expect(r.status).toBe(302);
  return r.headers.get("set-cookie")!.split(";")[0];
}

const request = (c: string, url: string) =>
  fetch(`${base()}/api/request`, {
    method: "POST",
    headers: { cookie: c, "content-type": "application/json" },
    body: JSON.stringify({ url })
  });

const waitFor = async (ok: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
};

describe("song request server", () => {
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "song-request-"));
    fs.mkdirSync(path.join(dir, "web"));
    fs.writeFileSync(path.join(dir, "web", "index.html"), "<title>Request a song</title>");
    port++;
  });

  afterEach(async () => {
    await server?.stop();
    server = null;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("makes a QR key on first start and keeps a given one", async () => {
    make();
    expect(key).toMatch(/^[A-Za-z0-9_-]{16}$/);
    await server!.stop();
    make({}, "fixed-key");
    expect(key).toBe("fixed-key");
  });

  it("only lets guests with the QR key in", async () => {
    await make().start();
    expect((await fetch(`${base()}/`)).status).toBe(403);
    expect((await fetch(`${base()}/api/preview?url=x`)).status).toBe(403);
    expect((await fetch(`${base()}/?k=wrong`, { redirect: "manual" })).status).toBe(403);
    const c = await cookie();
    const page = await fetch(`${base()}/`, { headers: { cookie: c } });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Request a song");
  });

  it("locks old QR codes and cookies out after a new key", async () => {
    await make().start();
    const c = await cookie();
    const old = key;
    server!.rotateKey();
    expect(key).not.toBe(old);
    expect((await fetch(`${base()}/`, { headers: { cookie: c } })).status).toBe(403);
    expect((await fetch(`${base()}/?k=${old}`, { redirect: "manual" })).status).toBe(403);
  });

  it("rejects text that is no song link", async () => {
    await make().start();
    const r = await request(await cookie(), "hello there");
    expect(r.status).toBe(400);
    expect((await r.json()).error).toMatch(/doesn't look like/);
  });

  it("takes a song already in the folder without downloading it, once", async () => {
    fs.mkdirSync(path.join(dir, "out"));
    fs.writeFileSync(path.join(dir, "out", `Never Gonna Give You Up [${VIDEO}].m4a`), "");
    await make().start();
    const c = await cookie();
    const r = await request(c, `Check this out ${LINK} via YouTube`);
    expect(await r.json()).toMatchObject({ ok: true, message: "The DJ already has this one!" });
    const list = server!.listRequests();
    expect(list.requests).toHaveLength(1);
    expect(list.requests[0]).toMatchObject({
      status: "done",
      skipped: true,
      title: "Never Gonna Give You Up",
      tag: VIDEO
    });
    // the guest IP stays private
    expect(list.requests[0]).not.toHaveProperty("ip");
    // the same song again: a duplicate, not a second request
    expect(await (await request(c, LINK)).json()).toMatchObject({ duplicate: true });
    expect(server!.listRequests().requests).toHaveLength(1);
  });

  it("marks a failed download, retries it, and hides it", async () => {
    // node rejects yt-dlp's options and exits at once: a failed download
    await make({ ytdlp: process.execPath }).start();
    await request(await cookie(), LINK);
    await waitFor(() => server!.listRequests().requests[0]?.status === "failed");
    const failed = server!.listRequests().requests[0];
    expect(failed.error).toBeTruthy();
    server!.retry(failed.id);
    await waitFor(() => server!.listRequests().requests[0]?.status === "failed");
    server!.hide(failed.id);
    expect(server!.listRequests().requests).toHaveLength(0);
  });

  it("doesn't count yt-dlp's work files as downloaded, and removes them after a failed try", async () => {
    const out = path.join(dir, "out");
    fs.mkdirSync(out);
    // what a download killed during the m4a conversion leaves behind
    fs.writeFileSync(path.join(out, `Song [${VIDEO}].temp.m4a`), "");
    fs.writeFileSync(path.join(out, `Song [${VIDEO}].m4a.part`), "");
    fs.writeFileSync(path.join(out, `Other [keep-me].m4a`), "");
    await make({ ytdlp: process.execPath }).start();
    const r = await request(await cookie(), LINK);
    expect((await r.json()).message).toBe("Got it! The DJ has your song.");
    await waitFor(() => server!.listRequests().requests[0]?.status === "failed");
    await waitFor(() => fs.readdirSync(out).length === 1);
    expect(fs.readdirSync(out)).toEqual(["Other [keep-me].m4a"]);
  });

  it("limits the requests per guest", async () => {
    await make({ rateAttempts: 3 }).start();
    const c = await cookie();
    for (let i = 0; i < 3; i++) expect((await request(c, "no link")).status).toBe(400);
    expect((await request(c, "no link")).status).toBe(429);
  });

  it("keeps the list across a restart", async () => {
    fs.mkdirSync(path.join(dir, "out"));
    fs.writeFileSync(path.join(dir, "out", `Song [${VIDEO}].m4a`), "");
    await make({}, "k").start();
    await request(await cookie(), LINK);
    const id = server!.listRequests().requests[0].id;
    server!.hide(id);
    await server!.stop();
    await make({}, "k").start();
    expect(server!.listRequests().requests).toHaveLength(0); // hidden stays hidden
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "requests.json"), "utf8"));
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ id, hidden: true, status: "done" });
  });

  it("frees the port on stop, also with a guest connection open", async () => {
    await make().start();
    await fetch(`${base()}/`, { headers: { connection: "keep-alive" } });
    await server!.stop();
    server = null;
    await make().start(); // same port again
  });

  it("reports a taken port as a failed start", async () => {
    await make().start();
    const second = createSongRequestServer({
      settings: { guestPort: port, outDir: path.join(dir, "out2") },
      partyKey: "x",
      onPartyKey: () => undefined,
      dataFile: path.join(dir, "r2.json"),
      webDist: path.join(dir, "web"),
      log: () => undefined
    });
    await expect(second.start()).rejects.toMatchObject({ code: "EADDRINUSE" });
    await second.stop();
  });

  it("makes a WiFi QR code with the key", async () => {
    await make({ guestHost: "192.168.1.50" }, "secret-key").start();
    const qr = await server!.qr(null);
    expect(qr.isPublic).toBe(false);
    expect(qr.url).toBe(`http://192.168.1.50:${port}`);
    expect(qr.svg.startsWith("<svg")).toBe(true);
  });

  it("points the QR code at the public address when there is one", async () => {
    await make({ publicUrl: "https://party.example.ts.net/" }, "k").start();
    const qr = await server!.qr(null);
    expect(qr).toMatchObject({ isPublic: true, url: "https://party.example.ts.net" });
    expect(qr.options[0]).toEqual({ label: "Internet (no WiFi needed)", ip: null });
  });

  it("has no library without a catalog", async () => {
    await make().start();
    const c = await cookie();
    const r = await fetch(`${base()}/api/catalog`, { headers: { cookie: c } });
    expect(r.status).toBe(404);
  });

  /** A library of tracks "1".."9"; "9" was played tonight. */
  const library = (searches: unknown[] = []): SongCatalog => ({
    search: async (q, offset, limit) => {
      searches.push({ q, offset, limit });
      return { ranked: true, total: 1, tracks: [{ id: "42", title: "Song", artist: "Artist" }] };
    },
    get: async (id) =>
      /^\d$/.test(id)
        ? {
            title: `Song ${id}`,
            artist: "Artist",
            key: "9A",
            bpm: 124,
            file: `D:/Music/${id}.mp3`,
            played: id === "9"
          }
        : null
  });

  /** A guest coming from its own IP (via the tunnel's forwarded header). */
  const pickAs = (c: string, ip: string) => (trackId: string) =>
    fetch(`${base()}/api/request`, {
      method: "POST",
      headers: { cookie: c, "content-type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify({ trackId })
    });

  it("lets guests search the library and request from it", async () => {
    const searches: unknown[] = [];
    const alerts: RequestAlert[] = [];
    await make({}, "", library(searches), (a) => alerts.push(a)).start();
    const c = await cookie();

    const page = await fetch(`${base()}/api/catalog?q=son&limit=500`, { headers: { cookie: c } });
    expect(await page.json()).toEqual({
      ranked: true,
      total: 1,
      tracks: [{ id: "42", title: "Song", artist: "Artist" }]
    });
    expect(searches).toEqual([{ q: "son", offset: 0, limit: 50 }]);
    await fetch(`${base()}/api/catalog?q=%20s%20`, { headers: { cookie: c } });
    expect(searches[1]).toEqual({ q: "", offset: 0, limit: 30 }); // 1 character: the default list

    const pick = pickAs(c, "10.0.0.1");
    expect((await pick("42")).status).toBe(404);
    expect((await pick("9")).status).toBe(409); // played tonight
    expect(await (await pick("1")).json()).toMatchObject({ ok: true });

    const [r] = server!.listRequests().requests;
    expect(r).toMatchObject({
      source: "library",
      status: "done",
      title: "Song 1",
      artists: ["Artist"],
      key: "9A",
      bpm: 124,
      file: "D:/Music/1.mp3"
    });
    expect(alerts).toEqual([
      { id: r.id, source: "library", title: "Song 1", artists: ["Artist"], votes: 1 }
    ]);
  });

  it("counts other guests asking for the same library song as votes", async () => {
    const alerts: RequestAlert[] = [];
    const votes: unknown[] = [];
    await make(
      {},
      "",
      library(),
      (a) => alerts.push(a),
      (v) => votes.push(v)
    ).start();
    const c = await cookie();
    // through the "tunnel" (127.0.0.1), so x-forwarded-for tells the guests apart
    expect(await (await pickAs(c, "10.0.0.1")("1")).json()).toMatchObject({ ok: true });
    expect(await (await pickAs(c, "10.0.0.1")("1")).json()).toMatchObject({ duplicate: true });
    expect(await (await pickAs(c, "10.0.0.2")("1")).json()).toMatchObject({
      duplicate: true,
      message: expect.stringContaining("2 requests")
    });
    expect(votes).toEqual([{ id: 1, votes: 2 }]);
    expect(alerts).toHaveLength(1); // the request, not the vote
    const list = server!.listRequests().requests;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ votes: 2 });
    expect(list[0]).not.toHaveProperty("voters"); // guest IPs stay private
  });

  it("hands library picks and songs already in the folder to Spotify, and keeps the result", async () => {
    const ready: unknown[] = [];
    server = createSongRequestServer({
      settings: { guestPort: port, outDir: path.join(dir, "out") },
      partyKey: "k",
      onPartyKey: () => undefined,
      dataFile: path.join(dir, "requests.json"),
      webDist: path.join(dir, "web"),
      log: () => undefined,
      catalog: library(),
      onReady: (s) => ready.push(s)
    });
    key = "k";
    fs.mkdirSync(path.join(dir, "out"), { recursive: true });
    fs.writeFileSync(path.join(dir, "out", `Never Gonna Give You Up [${VIDEO}].m4a`), "");
    await server.start();
    const c = await cookie();
    await pickAs(c, "10.0.0.1")("1");
    await request(c, LINK);
    expect(ready).toEqual([
      {
        id: 1,
        source: "library",
        tag: "rb-1",
        title: "Song 1",
        artists: ["Artist"],
        durationSec: null,
        key: "9A"
      },
      {
        id: 2,
        source: "youtube",
        tag: VIDEO,
        title: "Never Gonna Give You Up",
        artists: [],
        durationSec: null,
        key: null
      }
    ]);
    server.setSpotify(1, { status: "not-found" });
    expect(server.listRequests().requests.find((r) => r.id === 1)?.spotify).toEqual({
      status: "not-found"
    });
  });

  it("tells phones behind one IP apart by their device cookie", async () => {
    await make({ rateLibrary: 1 }, "", library()).start();
    const c = await cookie();
    // the first page load gives each phone its own device cookie
    const device = async () => {
      const r = await fetch(`${base()}/`, { headers: { cookie: c } });
      const set = r.headers.get("set-cookie") ?? "";
      expect(set).toMatch(/party_dev=[\w-]{16}\.[\w-]{16};/);
      return `${c}; ${set.split(";")[0]}`;
    };
    const [a, b] = [await device(), await device()];
    expect(a).not.toBe(b);
    const pick = (cookies: string, trackId: string) =>
      fetch(`${base()}/api/request`, {
        method: "POST",
        headers: { cookie: cookies, "content-type": "application/json" },
        body: JSON.stringify({ trackId })
      });
    expect((await pick(a, "1")).status).toBe(200);
    expect((await pick(a, "2")).status).toBe(429); // a's own limit
    expect((await pick(b, "2")).status).toBe(200); // same IP, other phone
    expect(await (await pick(b, "1")).json()).toMatchObject({
      message: expect.stringContaining("2 requests")
    });
    expect(server!.listRequests().requests[0]).not.toHaveProperty("guest");
  });

  it("ignores made-up device cookies and caps votes per IP", async () => {
    await make({}, "", library()).start();
    const c = await cookie();
    const voteAs = (dev: string) =>
      fetch(`${base()}/api/request`, {
        method: "POST",
        headers: { cookie: `${c}; party_dev=${dev}`, "content-type": "application/json" },
        body: JSON.stringify({ trackId: "1" })
      }).then((r) => r.json());
    await voteAs("aaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbb"); // the request (forged cookie = the IP)
    // forged IDs all count as the same IP guest: no extra votes
    expect(await voteAs("cccccccccccccccc.dddddddddddddddd")).toMatchObject({
      message: "You already asked for this one!"
    });
    // real signed IDs from the server: votes stop at VOTES_PER_IP (5) for one IP
    const signed = async () => {
      const r = await fetch(`${base()}/`, { headers: { cookie: c } });
      return (r.headers.get("set-cookie") ?? "").split(";")[0].split("=")[1];
    };
    for (let i = 0; i < 6; i++) await voteAs(await signed());
    expect(server!.listRequests().requests[0].votes).toBe(5);
  });

  it("turns a link to a song the DJ owns into a library pick", async () => {
    // YouTube's oEmbed answers from here; the test's own calls go to the real server
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (url: string | URL, init?: RequestInit) =>
      String(url).startsWith("https://www.youtube.com/oembed")
        ? Promise.resolve(
            new Response(
              JSON.stringify({ title: "Owned Song (Official Video)", author_name: "Artist" })
            )
          )
        : realFetch(url, init)
    );
    try {
      const matched: unknown[] = [];
      await make({}, "", {
        ...library(),
        match: async (song) => {
          matched.push(song);
          return "3";
        }
      }).start();
      const c = await cookie();
      expect(await (await request(c, LINK)).json()).toMatchObject({ ok: true });
      expect(matched).toEqual([
        {
          source: "youtube",
          title: "Owned Song (Official Video)",
          artists: ["Artist"],
          durationSec: null
        }
      ]);
      expect(server!.listRequests().requests).toEqual([
        expect.objectContaining({ source: "library", tag: "rb-3", status: "done", title: "Song 3" })
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("pauses requests without closing the page, and names the party", async () => {
    await make({}, "", library()).start();
    server!.setParty("Club X");
    const c = await cookie();
    const info = async () => (await fetch(`${base()}/api/info`, { headers: { cookie: c } })).json();
    expect(await info()).toEqual({ party: "Club X", paused: false });
    server!.setPaused(true);
    expect(await info()).toEqual({ party: "Club X", paused: true });
    expect((await pickAs(c, "10.0.0.1")("1")).status).toBe(423);
    expect((await fetch(`${base()}/api/catalog`, { headers: { cookie: c } })).status).toBe(423);
    expect((await fetch(`${base()}/`, { headers: { cookie: c } })).status).toBe(200);
    server!.setPaused(false);
    expect((await pickAs(c, "10.0.0.1")("1")).status).toBe(200);
  });

  it("answers Hungarian phones in Hungarian", async () => {
    await make({}, "", library()).start();
    const c = await cookie();
    const r = await fetch(`${base()}/api/request`, {
      method: "POST",
      headers: {
        cookie: c,
        "content-type": "application/json",
        "accept-language": "hu-HU,hu;q=0.9,en;q=0.8"
      },
      body: JSON.stringify({ trackId: "9" })
    });
    expect(await r.json()).toEqual({ error: "Ezt a DJ ma este már lejátszotta!" });
    const locked = await fetch(`${base()}/`, { headers: { "accept-language": "hu" } });
    expect(await locked.text()).toContain("Olvasd be a QR-kódot");
  });

  it("forgets who asked once the night is over", async () => {
    const old = new Date(Date.now() - 13 * 3600 * 1000).toISOString();
    fs.writeFileSync(
      path.join(dir, "requests.json"),
      JSON.stringify([
        {
          id: 1,
          source: "library",
          tag: "rb-1",
          url: "",
          createdAt: old,
          status: "done",
          ip: "1.2.3.4",
          guest: "d:x",
          voters: ["d:x"]
        },
        {
          id: 2,
          source: "library",
          tag: "rb-2",
          url: "",
          createdAt: new Date().toISOString(),
          status: "done",
          ip: "5.6.7.8"
        }
      ])
    );
    make();
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "requests.json"), "utf8"));
    expect(saved[0]).not.toHaveProperty("ip");
    expect(saved[0]).not.toHaveProperty("guest");
    expect(saved[0]).not.toHaveProperty("voters");
    expect(saved[1].ip).toBe("5.6.7.8");
  });

  it("limits library picks per guest on their own", async () => {
    await make({ rateLibrary: 2, rateMax: 1 }, "", library()).start();
    const c = await cookie();
    const pick = pickAs(c, "10.0.0.1");
    expect((await pick("1")).status).toBe(200);
    expect((await pick("2")).status).toBe(200); // more than rateMax: library picks don't count there
    expect((await pick("3")).status).toBe(429);
    expect((await pickAs(c, "10.0.0.2")("3")).status).toBe(200);
  });
});
