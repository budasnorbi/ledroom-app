import type ChildProcess from "child_process";
import { EventEmitter } from "events";
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createSongRequestServer,
  type RequestAlert,
  type SongRequestServer
} from "@backend/nest/features/song-request/server";

const downloads: EventEmitter[] = [];
/** "converting-yt-dlp" is a download that stays in its conversion. */
vi.mock("child_process", async (original) => {
  const real = await original<typeof ChildProcess>();
  const stream = () => Object.assign(new EventEmitter(), { setEncoding: () => undefined });
  return {
    ...real,
    spawn: (cmd: string, args: string[], opts: ChildProcess.SpawnOptions) => {
      if (cmd !== "converting-yt-dlp") return real.spawn(cmd, args, opts);
      const proc = new EventEmitter();
      downloads.push(proc);
      return Object.assign(proc, {
        ...{ stdout: stream(), stderr: stream() },
        ...{ pid: undefined, exitCode: null }
      });
    }
  };
});

const PORT = 4718; // guests-evening.test.ts, run at the same time, counts up from 4722
const base = `http://127.0.0.1:${PORT}`;
const realFetch = globalThis.fetch;
let dir: string;
let servers: SongRequestServer[] = [];
let alerts: RequestAlert[] = [];

function make(ytdlp = process.execPath): SongRequestServer {
  const s = createSongRequestServer({
    settings: { guestPort: PORT, outDir: path.join(dir, "out"), ytdlp, rateMax: 5 },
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

it("a song sent again while its removed request still downloads does not get the work file", async () => {
  const server = make("converting-yt-dlp");
  await server.start();
  vi.stubGlobal("fetch", async () => Response.json({}));
  const send = () =>
    realFetch(`${base}/api/request`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: "party_key=fixed-key" },
      body: JSON.stringify({ url: "https://youtu.be/dQw4w9WgXcQ" })
    });
  await send();
  expect(server.listRequests().requests[0].status).toBe("downloading");
  // ffmpeg reads the downloaded sound and writes the song: neither is finished
  fs.writeFileSync(path.join(dir, "out", "Song [dQw4w9WgXcQ].webm"), "");
  server.hide(1);
  await send();
  expect(server.listRequests().requests).toMatchObject([{ id: 2, status: "queued" }]);
  const stopping = server.stop();
  downloads[0].emit("close"); // killed
  await stopping;
}, 15_000);
