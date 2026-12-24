import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createSongRequestServer,
  type RequestAlert,
  type SongRequestServer
} from "@backend/nest/features/song-request/server";

const PORT = 4724;
const base = `http://127.0.0.1:${PORT}`;
const realFetch = globalThis.fetch;
let dir: string;
let servers: SongRequestServer[] = [];
let alerts: RequestAlert[] = [];

function make(): SongRequestServer {
  const s = createSongRequestServer({
    settings: { guestPort: PORT, outDir: path.join(dir, "out"), ytdlp: process.execPath },
    partyKey: "fixed-key",
    onPartyKey: () => undefined,
    dataFile: path.join(dir, "requests.json"),
    webDist: path.join(dir, "web"),
    log: () => undefined,
    onRequest: (a) => alerts.push(a)
  });
  servers.push(s);
  return s;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "song-request-"));
  fs.mkdirSync(path.join(dir, "web"));
  fs.writeFileSync(path.join(dir, "web", "index.html"), "x");
  servers = [];
  alerts = [];
});
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const s of servers) await s.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

it("a stranger without the QR key gets no file paths of the laptop from a broken request", async () => {
  await make().start();
  const r = await realFetch(`${base}/`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{"
  });
  const text = await r.text();
  expect(text).not.toContain("node_modules");
});

it("a guest gets a readable error, not a stack, for a track id that is no text", async () => {
  await make().start();
  const r = await realFetch(`${base}/api/request`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: "party_key=fixed-key" },
    body: '{"trackId":{"toString":1}}'
  });
  expect(await r.text()).not.toContain("server.ts");
});

it("a link looked up while the server restarts leaves the new server's list alone", async () => {
  const old = {
    id: 1,
    source: "youtube",
    tag: "dQw4w9WgXcQ",
    url: "https://youtu.be/dQw4w9WgXcQ",
    title: "Old",
    status: "done",
    createdAt: new Date().toISOString()
  };
  const file = path.join(dir, "requests.json");
  fs.writeFileSync(file, JSON.stringify([old]));

  // Apple's lookup answers late; nothing leaves this machine
  let answer!: () => void;
  let asked = false;
  vi.stubGlobal("fetch", (url: string) => {
    expect(String(url)).toContain("itunes.apple.com/lookup");
    asked = true;
    return new Promise<Response>((resolve) => {
      answer = () =>
        resolve(
          Response.json({
            results: [
              { wrapperType: "track", trackName: "Song", artistName: "A", trackTimeMillis: 2e5 }
            ]
          })
        );
    });
  });

  const first = make();
  await first.start();
  const sent = realFetch(`${base}/api/request`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: "party_key=fixed-key" },
    body: JSON.stringify({ url: "https://music.apple.com/us/song/987654321" })
  }).catch(() => null);
  await vi.waitFor(() => expect(asked).toBe(true));

  // the DJ saves a setting: SongRequestService.saveSettings stops this server and starts a new one
  await first.stop();
  const second = make();
  await second.start();
  second.hide(1); // and removes a request
  answer();
  await sent;
  await new Promise((r) => setTimeout(r, 200));

  const saved = JSON.parse(fs.readFileSync(file, "utf8")) as { id: number; hidden?: boolean }[];
  const inList = second.listRequests().requests.map((r) => r.title);
  expect({
    removedStaysRemoved: saved.find((r) => r.id === 1)?.hidden,
    alertsNotInList: alerts.filter((a) => !inList.includes(a.title)).map((a) => a.title)
  }).toEqual({
    removedStaysRemoved: true,
    alertsNotInList: []
  });
});
