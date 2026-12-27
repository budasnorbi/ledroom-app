import type * as ChildProcess from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it, vi } from "vitest";

// Runs the real yt-dlp the server asks for, offline: its link (last argument) becomes a saved info file.
const offline = vi.hoisted(() => ({ info: "" }));
vi.mock("child_process", async (original) => {
  const real = await original<typeof ChildProcess>();
  return {
    ...real,
    spawn: (cmd: string, args: string[], opts: ChildProcess.SpawnOptions) =>
      offline.info && args.includes("--no-simulate")
        ? real.spawn(cmd, [...args.slice(0, -1), "--load-info-json", offline.info], opts)
        : real.spawn(cmd, args, opts)
  };
});

import { matchLibrary, searchCatalog } from "@backend/nest/features/song-request/catalog";
import { createSongRequestServer } from "@backend/nest/features/song-request/server";
import type { LibraryTrack } from "@backend/nest/features/set-builder/set-builder.schemas";

const track = (id: string, artist: string, title: string, lengthS = 200): LibraryTrack => ({
  id,
  title,
  artist,
  genre: null,
  bpm: 126,
  key: null,
  camelot: null,
  energy: null,
  phases: [],
  lengthS,
  mix: null,
  rating: null,
  filePath: `D:/Music/${id}.mp3`,
  url: "",
  imageUrl: null
});
const find = (lib: LibraryTrack[], q: string) =>
  searchCatalog(lib, { q, now: null, offset: 0, limit: 30 }).tracks.map((t) => t.id);

const YTDLP = path.join(process.env.APPDATA ?? "", "Python/Python312/Scripts/yt-dlp.exe");

describe("song requests: search, versions and skipped downloads", () => {
  let cleanup: (() => Promise<void>) | null = null;
  afterEach(async () => {
    offline.info = "";
    await cleanup?.();
    cleanup = null;
  });

  it("finds a song typed as 'Artist - Title'", () => {
    const lib = [track("lv", "Avicii", "Levels")];
    expect(find(lib, "avicii levels")).toEqual(["lv"]);
    expect(find(lib, "Avicii - Levels")).toEqual(["lv"]);
  });

  it("finds letters without a decomposed form typed plainly (ø, ł, đ)", () => {
    const lib = [track("r", "Röyksopp", "Eple"), track("m", "Røyksopp", "Eple")];
    expect(find(lib, "royksopp").sort()).toEqual(["m", "r"]);
  });

  it("a link to the song is not the DJ's acapella or instrumental of it", () => {
    const youtube = {
      source: "youtube",
      title: "Avicii - Levels (Official Video)",
      artists: ["AviciiVEVO"],
      durationSec: null
    };
    const spotify = { source: "spotify", title: "Levels", artists: ["Avicii"], durationSec: 200 };
    const original = track("song", "Avicii", "Levels (Original Mix)");
    for (const version of ["Acapella", "Instrumental"]) {
      const tool = track("tool", "Avicii", `Levels (${version})`);
      for (const song of [youtube, spotify]) {
        expect.soft(matchLibrary([tool], song)).toBeNull();
        expect.soft(matchLibrary([tool, original], song)).toBe("song");
      }
    }
  });

  it.skipIf(!fs.existsSync(YTDLP))(
    "tells the DJ that a YouTube link was too long",
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "song-request-"));
      offline.info = path.join(dir, "info.json");
      fs.writeFileSync(
        offline.info,
        JSON.stringify({
          id: "dQw4w9WgXcQ",
          title: "Two hour mix",
          extractor: "youtube",
          extractor_key: "Youtube",
          webpage_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
          duration: 7200,
          formats: [
            {
              format_id: "140",
              url: "http://127.0.0.1:9/a.m4a",
              ext: "m4a",
              acodec: "aac",
              vcodec: "none"
            }
          ]
        })
      );
      fs.writeFileSync(
        path.join(dir, "requests.json"),
        JSON.stringify([
          {
            id: 1,
            source: "youtube",
            tag: "dQw4w9WgXcQ",
            url: "https://youtu.be/dQw4w9WgXcQ",
            createdAt: new Date().toISOString(),
            status: "queued"
          }
        ])
      );
      const server = createSongRequestServer({
        settings: {
          guestPort: 4914,
          outDir: path.join(dir, "out"),
          ytdlp: YTDLP,
          maxDurationSec: 500
        },
        partyKey: "k",
        onPartyKey: () => undefined,
        dataFile: path.join(dir, "requests.json"),
        webDist: dir,
        log: () => undefined
      });
      cleanup = async () => {
        await server.stop();
        fs.rmSync(dir, { recursive: true, force: true });
      };
      await server.start();
      await vi.waitFor(() => expect(server.listRequests().requests[0].status).toBe("failed"), {
        timeout: 25_000,
        interval: 100
      });
      expect(server.listRequests().requests[0].error).toBe("longer than 8.3 min");
    },
    30_000
  );
});
