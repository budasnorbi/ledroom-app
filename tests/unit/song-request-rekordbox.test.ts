import net from "net";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it } from "vitest";
import {
  RekordboxPlaylist,
  sendCommand,
  stemMixerAddress,
  type RekordboxPlaylistStored,
  type RekordboxResult
} from "@backend/nest/features/song-request/rekordbox-playlist";

/** A fake StemMixer on a pipe / socket: answers each line with `answer(line)`. */
function fakeStemMixer(answer: (line: string) => string) {
  const address =
    process.platform === "win32"
      ? `\\\\.\\pipe\\ledroom-test-${process.pid}-${Math.random().toString(36).slice(2)}`
      : path.join(os.tmpdir(), `ledroom-test-${process.pid}-${Date.now()}.sock`);
  const lines: string[] = [];
  const server = net.createServer((sock) => {
    let buf = "";
    sock.setEncoding("utf8");
    sock.on("data", (d: string) => {
      buf += d;
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        lines.push(line);
        sock.write(`${answer(line)}\n`);
      }
    });
  });
  return {
    address,
    lines,
    listen: () => new Promise<void>((r) => server.listen(address, r)),
    close: () => new Promise<void>((r) => server.close(() => r()))
  };
}

describe("rekordbox request playlist (StemMixer)", () => {
  let close: (() => Promise<void>) | null = null;
  afterEach(async () => {
    await close?.();
    close = null;
  });

  it("knows StemMixer's address on each platform", () => {
    expect(stemMixerAddress("win32")).toBe("\\\\.\\pipe\\StemMixerRequests");
    expect(stemMixerAddress("darwin")).toMatch(
      /Library[\\/]Application Support[\\/]StemMixer[\\/]requests\.sock$/
    );
  });

  it("sends one line and reads one reply", async () => {
    const fake = fakeStemMixer((l) =>
      l === "PING" ? "OK StemMixer 7.2.20" : "ERR unknown command"
    );
    await fake.listen();
    close = fake.close;
    expect(await sendCommand("PING", fake.address)).toBe("OK StemMixer 7.2.20");
    await expect(sendCommand("PING", `${fake.address}-nobody`, 2000)).rejects.toThrow(
      /not running/
    );
  });

  it.skipIf(process.platform === "win32")(
    "reads a socket file left behind by a closed rekordbox as not running",
    async () => {
      const stale = path.join(os.tmpdir(), `ledroom-stale-${process.pid}-${Date.now()}.sock`);
      // a Unix socket server killed without unlinking its file leaves exactly this behind
      const fs = await import("fs");
      const { execFileSync } = await import("child_process");
      const script = `require("net").createServer().listen(${JSON.stringify(stale)}, () => process.kill(process.pid, "SIGKILL"))`;
      expect(() => execFileSync(process.execPath, ["-e", script], { stdio: "ignore" })).toThrow();
      expect(fs.existsSync(stale)).toBe(true);
      await expect(sendCommand("PING", stale, 2000)).rejects.toThrow(/not running/);
      fs.rmSync(stale, { force: true });
    }
  );

  it("sends requests that came while rekordbox was closed once it answers", async () => {
    let up = false;
    let stored: RekordboxPlaylistStored = { enabled: true, playlist: "Party Requests" };
    const sent: string[] = [];
    const reports: [number, RekordboxResult][] = [];
    const rb = new RekordboxPlaylist({
      load: () => stored,
      save: (s) => (stored = s),
      report: (id, r) => reports.push([id, r]),
      log: () => undefined,
      retryMs: 20,
      send: async (line) => {
        if (!up) throw new Error("rekordbox with StemMixer is not running");
        sent.push(line);
        return line === "PING" ? "OK StemMixer 7.2.20" : "OK 42 0";
      }
    });
    rb.add(1, "D:\\Music\\Levels.mp3");
    await rb.idle();
    expect(reports).toEqual([
      [1, { status: "failed", error: "rekordbox with StemMixer is not running" }]
    ]);
    up = true; // rekordbox started: the retry timer pings and sends the file again
    await new Promise((r) => setTimeout(r, 100));
    await rb.idle();
    expect(sent).toEqual(["PING", "ADD Party Requests\tD:\\Music\\Levels.mp3"]);
    expect(reports.at(-1)).toEqual([1, { status: "added", playlist: "Party Requests" }]);
  });

  it("doesn't send a request the DJ removed while rekordbox was closed", async () => {
    let up = false;
    const sent: string[] = [];
    const rb = new RekordboxPlaylist({
      load: () => ({ enabled: true, playlist: "Party Requests" }),
      save: () => undefined,
      report: () => undefined,
      log: () => undefined,
      retryMs: 20,
      send: async (line) => {
        if (!up) throw new Error("StemMixer did not answer");
        sent.push(line);
        return "OK 1";
      }
    });
    rb.add(1, "D:\\a.mp3");
    rb.add(2, "D:\\b.mp3");
    await rb.idle();
    rb.forget(1);
    up = true;
    await rb.status();
    await rb.idle();
    expect(sent.filter((l) => l.startsWith("ADD"))).toEqual(["ADD Party Requests\tD:\\b.mp3"]);
  });

  it("adds each file once, in order, and reports what rekordbox said", async () => {
    const fake = fakeStemMixer((l) =>
      l.includes("missing.m4a") ? "ERR file not found" : "OK 42 1"
    );
    await fake.listen();
    close = fake.close;
    let stored: RekordboxPlaylistStored = { enabled: true, playlist: "Party Requests" };
    const reports: [number, RekordboxResult][] = [];
    const rb = new RekordboxPlaylist({
      load: () => stored,
      save: (s) => (stored = s),
      report: (id, r) => reports.push([id, r]),
      log: () => undefined,
      send: (line) => sendCommand(line, fake.address, 5000)
    });
    rb.add(1, "D:\\Music\\Levels.mp3");
    rb.add(2, "D:\\Music\\levels.MP3"); // same file again: sent once
    rb.add(3, "D:\\PartyRequests\\missing.m4a");
    await rb.idle();
    expect(fake.lines).toEqual([
      "ADD Party Requests\tD:\\Music\\Levels.mp3",
      "ADD Party Requests\tD:\\PartyRequests\\missing.m4a"
    ]);
    expect(reports).toEqual([
      [1, { status: "added", playlist: "Party Requests" }],
      [3, { status: "failed", error: "file not found" }]
    ]);
    // switched off: nothing is sent
    rb.configure({ enabled: false });
    rb.add(4, "D:\\Music\\Other.mp3");
    await rb.idle();
    expect(fake.lines).toHaveLength(2);
  });
});
