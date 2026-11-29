import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SongRequestServer, SongRequestSettings } from "song-request";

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

function make(over: Partial<SongRequestSettings> = {}, partyKey = "") {
  key = partyKey;
  server = createSongRequestServer({
    settings: { guestPort: port, outDir: path.join(dir, "out"), ...over },
    partyKey,
    onPartyKey: (k) => (key = k),
    dataFile: path.join(dir, "requests.json"),
    webDist: path.join(dir, "web"),
    log: () => undefined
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
});
