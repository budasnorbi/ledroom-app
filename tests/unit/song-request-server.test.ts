import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createSongRequestServer,
  expandHome,
  lanIps,
  type RequestAlert,
  type SongCatalog,
  type SongRequestServer,
  type SongRequestSettings
} from "@backend/nest/features/song-request/server";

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
  onRequest?: (alert: RequestAlert) => void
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
    onRequest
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

describe("expandHome", () => {
  it("puts the home folder in for a leading ~ only", () => {
    expect(expandHome("~")).toBe(os.homedir());
    expect(expandHome("~/Music")).toBe(`${os.homedir()}/Music`);
    expect(expandHome("~\\Music")).toBe(`${os.homedir()}\\Music`);
    expect(expandHome("~music")).toBe("~music");
    expect(expandHome("D:\\Music\\PartyRequests")).toBe("D:\\Music\\PartyRequests");
  });
});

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

  it("treats a cookie it can't decode as no cookie, not a server error", async () => {
    await make().start();
    const name = (await cookie()).split("=")[0];
    const r = await fetch(`${base()}/`, { headers: { cookie: `${name}=%E0%A4%A` } });
    expect(r.status).toBe(403);
    // a valid party key next to a broken device cookie still gets in
    const ok = await fetch(`${base()}/`, {
      headers: { cookie: `${await cookie()}; party_dev=%` }
    });
    expect(ok.status).toBe(200);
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

  it("takes a link sent twice at once only once", async () => {
    fs.mkdirSync(path.join(dir, "out"));
    // its own video: getMeta caches titles per video for the whole test file
    const video = "aaaaaaaaaaa";
    fs.writeFileSync(path.join(dir, "out", `Song [${video}].m4a`), "");
    // a slow library match: both sends wait in it, past the first duplicate check
    const slowMatch = {
      ...library(),
      match: () => new Promise<null>((r) => setTimeout(() => r(null), 100))
    };
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (url: string | URL, init?: RequestInit) =>
      String(url).startsWith("https://www.youtube.com/oembed")
        ? Promise.resolve(new Response(JSON.stringify({ title: "Song", author_name: "Artist" })))
        : realFetch(url, init)
    );
    try {
      await make({}, "", slowMatch).start();
      const c = await cookie();
      const link = `https://youtu.be/${video}`;
      await Promise.all([request(c, link), request(c, link)]);
      expect(server!.listRequests().requests).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("holds the per-guest limit for links sent at the same time", async () => {
    const slow = {
      ...library(),
      match: () => new Promise<null>((r) => setTimeout(() => r(null), 100))
    };
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (url: string | URL, init?: RequestInit) =>
      String(url).startsWith("http://127.0.0.1")
        ? realFetch(url, init)
        : Promise.resolve(new Response(JSON.stringify({ title: "Song", author_name: "Artist" })))
    );
    try {
      await make({ ytdlp: process.execPath, rateMax: 1 }, "", slow).start();
      const c = await cookie();
      const links = [1, 2, 3, 4].map((i) => `https://youtu.be/aaaaaaaaaa${i}`);
      const answers = await Promise.all(links.map((link) => request(c, link)));
      expect(answers.map((a) => a.status).sort()).toEqual([200, 429, 429, 429]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("marks a failed download, retries it, and hides it", async () => {
    // node rejects yt-dlp's options and exits at once: a failed download
    await make({ ytdlp: process.execPath }).start();
    const failedGuest = await cookie();
    await request(failedGuest, LINK);
    await waitFor(() => server!.listRequests().requests[0]?.status === "failed");
    const failed = server!.listRequests().requests[0];
    expect(failed.error).toBeTruthy();
    server!.retry(failed.id);
    await waitFor(() => server!.listRequests().requests[0]?.status === "failed");
    // the guest did not get their song: another one may be sent, one per guest or not
    const again = await request(failedGuest, LINK.replace(VIDEO, "bbbbbbbbbbb"));
    expect(again.status).toBe(200);
    await waitFor(() => server!.listRequests().requests.every((r) => r.status === "failed"));
    for (const r of server!.listRequests().requests) server!.hide(r.id);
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

  it("takes a link from an earlier party again, and one the DJ took off the list", async () => {
    const old = { source: "youtube", status: "done", title: "Old", file: "gone.m4a" };
    const now = new Date().toISOString();
    const saved = [
      { id: 1, tag: "aaaaaaaaaaa", createdAt: "2026-11-20T21:00:00.000Z" },
      { id: 2, tag: "bbbbbbbbbbb", createdAt: now, hidden: true },
      { id: 3, tag: "ccccccccccc", createdAt: now }
    ].map((r) => ({ ...old, ...r, url: `https://youtu.be/${r.tag}` }));
    fs.writeFileSync(path.join(dir, "requests.json"), JSON.stringify(saved));
    await make({ ytdlp: process.execPath, rateMax: 5 }).start();
    const c = await cookie();
    const repeat = async (tag: string) =>
      !!(await (await request(c, `https://youtu.be/${tag}`)).json()).duplicate;
    expect(await repeat("aaaaaaaaaaa")).toBe(false);
    expect(await repeat("bbbbbbbbbbb")).toBe(false);
    expect(await repeat("ccccccccccc")).toBe(true); // tonight's
  });

  it("tells a guest whose answer got lost that the song sent again is on the list", async () => {
    // both came from this guest a moment ago: the limit of one song is used up
    const mine = { status: "done", ip: "127.0.0.1", createdAt: new Date().toISOString() };
    fs.writeFileSync(
      path.join(dir, "requests.json"),
      JSON.stringify([
        { ...mine, id: 1, source: "youtube", tag: "ddddddddddd", url: "u", title: "Sent" },
        { ...mine, id: 2, source: "library", tag: "rb-1", url: "", title: "Owned" }
      ])
    );
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (url: string | URL, init?: RequestInit) =>
      String(url).startsWith("http://127.0.0.1")
        ? realFetch(url, init)
        : Promise.resolve(new Response(JSON.stringify({ title: "Owned", author_name: "A" })))
    );
    try {
      await make({ rateMax: 1 }, "", { ...library(), match: async () => "1" }).start();
      const c = await cookie();
      const send = async (id: string) => (await request(c, `https://youtu.be/${id}`)).json();
      expect(await send("ddddddddddd")).toMatchObject({ duplicate: true });
      // a link that became a library pick
      expect(await send("eeeeeeeeeee")).toMatchObject({ duplicate: true });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("a yt-dlp file that can't run fails the download, not the guest page", async () => {
    // an update cut off half-way: Windows refuses the file, and spawn throws
    const broken = path.join(dir, "yt-dlp.exe");
    fs.writeFileSync(broken, "");
    await make({ ytdlp: broken, rateMax: 5 }).start();
    const c = await cookie();
    for (const link of [LINK, LINK.replace(VIDEO, "bbbbbbbbbbb")])
      expect((await request(c, link)).status).toBe(200);
    await waitFor(() => server!.listRequests().requests.every((r) => r.status === "failed"));
    expect(server!.listRequests().requests).toHaveLength(2);
  });

  it("limits the requests per guest", async () => {
    await make({ rateAttempts: 3 }).start();
    const c = await cookie();
    for (let i = 0; i < 3; i++) expect((await request(c, "no link")).status).toBe(400);
    expect((await request(c, "no link")).status).toBe(429);
  });

  it("ignores a made-up CF-Connecting-IP behind Tailscale Funnel", async () => {
    await make({ rateAttempts: 3, tunnel: "tailscale" }).start();
    const c = await cookie();
    const send = (i: number) =>
      fetch(`${base()}/api/request`, {
        method: "POST",
        headers: {
          cookie: c,
          "content-type": "application/json",
          "cf-connecting-ip": `9.9.9.${i}`
        },
        body: JSON.stringify({ url: "no link" })
      });
    for (let i = 0; i < 3; i++) expect((await send(i)).status).toBe(400);
    expect((await send(3)).status).toBe(429);
  });

  it("tells guests apart by CF-Connecting-IP behind another tunnel (Cloudflare)", async () => {
    await make({ rateAttempts: 3, tunnel: "none", publicUrl: "https://party.example" }).start();
    const c = await cookie();
    const send = (i: number) =>
      fetch(`${base()}/api/request`, {
        method: "POST",
        headers: {
          cookie: c,
          "content-type": "application/json",
          "cf-connecting-ip": `9.9.9.${i}`
        },
        body: JSON.stringify({ url: "no link" })
      });
    // four guests, one try each: nobody reaches the limit of 3
    for (let i = 0; i < 4; i++) expect((await send(i)).status).toBe(400);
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

  it("says what to do when the download folder is on a drive that is gone", async () => {
    make({ outDir: path.join(dir, "web", "index.html", "out") });
    await expect((async () => server!.start())()).rejects.toThrow(/connect its drive/);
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
    expect(qr.link).toBe(`http://192.168.1.50:${port}/?k=secret-key`); // the printed PNG uses this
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
      return {
        ranked: true,
        total: 1,
        tracks: [{ id: "42", title: "Song", artist: "Artist", art: true }]
      };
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

  it("serves library artwork to guests with the QR cookie only", async () => {
    const art = path.join(dir, "art.jpg");
    fs.writeFileSync(art, "jpg");
    await make({}, "", { ...library(), cover: async (id) => (id === "42" ? art : null) }).start();
    expect((await fetch(`${base()}/api/cover/42`)).status).toBe(403);
    const c = await cookie();
    const ok = await fetch(`${base()}/api/cover/42`, { headers: { cookie: c } });
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("jpg");
    expect((await fetch(`${base()}/api/cover/7`, { headers: { cookie: c } })).status).toBe(404);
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
      tracks: [{ id: "42", title: "Song", artist: "Artist", art: true }]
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
    expect(alerts).toEqual([{ id: r.id, source: "library", title: "Song 1", artists: ["Artist"] }]);
  });

  it("takes a library song once a night: other guests hear it is already on the list", async () => {
    const alerts: RequestAlert[] = [];
    await make({}, "", library(), (a) => alerts.push(a)).start();
    const c = await cookie();
    // through the "tunnel" (127.0.0.1), so x-forwarded-for tells the guests apart
    expect(await (await pickAs(c, "10.0.0.1")("1")).json()).toMatchObject({ ok: true });
    expect(await (await pickAs(c, "10.0.0.2")("1")).json()).toMatchObject({
      duplicate: true,
      message: "Already on the list!"
    });
    expect(alerts).toHaveLength(1);
    const list = server!.listRequests().requests;
    expect(list).toHaveLength(1);
    expect(list[0]).not.toHaveProperty("ip"); // guest IPs stay private
  });

  it("lists library picks and songs already in the folder with their files", async () => {
    server = createSongRequestServer({
      settings: { guestPort: port, outDir: path.join(dir, "out") },
      partyKey: "k",
      onPartyKey: () => undefined,
      dataFile: path.join(dir, "requests.json"),
      webDist: path.join(dir, "web"),
      log: () => undefined,
      catalog: library()
    });
    key = "k";
    const song = path.join(dir, "out", `Never Gonna Give You Up [${VIDEO}].m4a`);
    fs.mkdirSync(path.join(dir, "out"), { recursive: true });
    fs.writeFileSync(song, "");
    await server.start();
    const c = await cookie();
    await pickAs(c, "10.0.0.1")("1");
    await request(c, LINK);
    expect(server.listRequests().requests.map((r) => [r.id, r.status, r.file])).toEqual(
      expect.arrayContaining([
        [1, "done", "D:/Music/1.mp3"],
        [2, "done", song]
      ])
    );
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
    expect(server!.listRequests().requests[0]).not.toHaveProperty("guest");
  });

  it("ignores made-up device cookies", async () => {
    await make({ rateLibrary: 1 }, "", library()).start();
    const c = await cookie();
    const pickAsDevice = (dev: string, trackId: string) =>
      fetch(`${base()}/api/request`, {
        method: "POST",
        headers: { cookie: `${c}; party_dev=${dev}`, "content-type": "application/json" },
        body: JSON.stringify({ trackId })
      });
    expect((await pickAsDevice("aaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbb", "1")).status).toBe(200);
    // a forged ID is not a new phone: it counts as the same IP guest, whose limit is used up
    expect((await pickAsDevice("cccccccccccccccc.dddddddddddddddd", "2")).status).toBe(429);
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

  it("pauses requests without closing the page", async () => {
    await make({}, "", library()).start();
    const c = await cookie();
    const info = async () => (await fetch(`${base()}/api/info`, { headers: { cookie: c } })).json();
    expect(await info()).toMatchObject({ paused: false });
    server!.setPaused(true);
    expect(await info()).toMatchObject({ paused: true });
    expect((await pickAs(c, "10.0.0.1")("1")).status).toBe(423);
    expect((await fetch(`${base()}/api/catalog`, { headers: { cookie: c } })).status).toBe(423);
    expect((await fetch(`${base()}/`, { headers: { cookie: c } })).status).toBe(200);
    server!.setPaused(false);
    expect((await pickAs(c, "10.0.0.1")("1")).status).toBe(200);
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

  it("caps library picks per guest within the songs-per-guest limit", async () => {
    await make({ rateLibrary: 2, rateMax: 3 }, "", library()).start();
    const c = await cookie();
    const pick = pickAs(c, "10.0.0.1");
    expect((await pick("1")).status).toBe(200);
    expect((await pick("2")).status).toBe(200);
    expect((await pick("3")).status).toBe(429); // rateLibrary
    expect((await pickAs(c, "10.0.0.2")("3")).status).toBe(200);
  });

  it("counts library picks toward the songs-per-guest limit", async () => {
    await make({ rateLibrary: 5, rateMax: 1 }, "", library()).start();
    const c = await cookie();
    const pick = pickAs(c, "10.0.0.1");
    expect((await pick("1")).status).toBe(200);
    const refused = await pick("2");
    expect(refused.status).toBe(429);
    expect((await refused.json()).error).toContain("1 song per guest every 15 minutes");
  });

  it("tells the guest page the per-guest limit", async () => {
    await make({ rateMax: 3 }, "", library()).start();
    const c = await cookie();
    const info = await (await fetch(`${base()}/api/info`, { headers: { cookie: c } })).json();
    expect(info).toEqual({ paused: false, perGuest: 3, windowMin: 15 });
  });
});

it("the QR code gets the WiFi address, not the one of WSL's adapter, which no phone reaches", () => {
  const card = (address: string, mac: string, more = {}) =>
    [{ address, mac, family: "IPv4", internal: false, ...more }] as os.NetworkInterfaceInfo[];
  expect(
    lanIps({
      Tailscale: card("100.98.85.7", "00:00:00:00:00:00"),
      "vEthernet (WSL)": card("172.19.144.1", "00:15:5D:12:34:56"),
      "Wi-Fi": card("192.168.50.62", "e8:65:38:12:34:56"),
      Loopback: card("127.0.0.1", "00:00:00:00:00:00", { internal: true }),
      gone: undefined
    })
  ).toEqual(["192.168.50.62", "100.98.85.7", "172.19.144.1"]);
});
