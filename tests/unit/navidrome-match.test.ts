import { scanLibrary, songMatcher } from "@backend/nest/features/set-builder/navidrome";
import { afterEach, describe, expect, it, vi } from "vitest";

describe("songMatcher", () => {
  const match = songMatcher([
    { id: "1", path: "/music/House/Artist - Track.mp3" },
    { id: "2", path: "/music/Techno/Same.mp3" },
    { id: "3", path: "/music/House/Same.mp3" },
    { id: "4", path: "Ünïcode/Café.flac" }
  ]);

  it("finds a file by name under another root, ignoring case and slashes", () => {
    expect(match("D:\\Music\\HOUSE\\artist - track.MP3")).toBe("1");
  });

  it("tells files with the same name apart by their folders", () => {
    expect(match("D:\\Music\\Techno\\Same.mp3")).toBe("2");
    expect(match("D:\\Music\\House\\Same.mp3")).toBe("3");
  });

  it("gives up when no single file is the best match", () => {
    expect(match("D:\\Other\\Same.mp3")).toBeNull();
    expect(match("D:\\Music\\Missing.mp3")).toBeNull();
  });

  it("matches unicode written in either normal form", () => {
    expect(match("D:\\Ünïcode\\Cafe\u0301.flac".normalize("NFD"))).toBe("4");
  });
});

describe("scanLibrary", () => {
  const session = {
    url: "http://nd",
    username: "u",
    token: "t",
    subsonicSalt: "s",
    subsonicToken: "x"
  };
  const answer = (body: object) =>
    new Response(JSON.stringify({ "subsonic-response": { status: "ok", ...body } }));
  afterEach(() => vi.unstubAllGlobals());

  it("starts a scan and waits until it is done", async () => {
    const calls: string[] = [];
    const states = [true, true, false];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url.split("/rest/")[1]);
      return answer({ scanStatus: { scanning: states.shift() } });
    });
    expect(await scanLibrary(session, { warn: vi.fn() }, 0)).toBe(true);
    expect(calls).toEqual(["startScan", "getScanStatus", "getScanStatus"]);
  });

  it("goes on without a scan when the account may not start one", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          JSON.stringify({
            "subsonic-response": { status: "failed", error: { message: "not authorized" } }
          })
        )
    );
    const warn = vi.fn();
    expect(await scanLibrary(session, { warn }, 0)).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("not authorized"));
  });
});
