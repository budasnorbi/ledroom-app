import { afterEach, describe, expect, it, vi } from "vitest";

const win = vi.hoisted(() => ({ visible: false }));
const lookup = vi.hoisted(() => ({ done: (() => undefined) as (...a: unknown[]) => void }));
vi.mock("child_process", async (orig) => ({
  ...(await orig<typeof import("child_process")>()),
  // the search for rekordbox's window (PowerShell / osascript) answers when the test says so
  execFile: (_c: string, _a: string[], _o: unknown, cb: (...a: unknown[]) => void) =>
    void (lookup.done = cb)
}));
vi.mock("electron", () => ({
  screen: {
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    screenToDipPoint: (p: unknown) => p,
    getDisplayNearestPoint: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 } })
  },
  BrowserWindow: class {
    webContents = { executeJavaScript: async () => undefined };
    isDestroyed = () => false;
    isVisible = () => win.visible;
    showInactive = () => void (win.visible = true);
    hide = () => void (win.visible = false);
    destroy = () => undefined;
    setBounds = () => undefined;
    setAlwaysOnTop = () => undefined;
    setIgnoreMouseEvents = () => undefined;
    setVisibleOnAllWorkspaces = () => undefined;
    loadURL = async () => undefined;
  }
}));

import { matchLibrary, searchCatalog } from "@backend/nest/features/song-request/catalog";
import { NIGHT_MS, PlayedTonight } from "@backend/nest/features/song-request/played-tonight";
import { RekordboxPlaylist } from "@backend/nest/features/song-request/rekordbox-playlist";
import { RequestOverlay } from "@backend/nest/features/song-request/request-overlay";
import {
  getMeta,
  parseInput,
  searchArgs,
  type ParsedSong
} from "@backend/nest/features/song-request/sources";
import type { LibraryTrack } from "@backend/nest/features/set-builder/set-builder.schemas";

const track = (id: string, artist: string, title: string) =>
  ({
    id,
    artist,
    title,
    lengthS: 200,
    bpm: 126,
    key: null,
    camelot: null,
    genre: null,
    imageUrl: null
  }) as LibraryTrack;
const youtube = (title: string) => ({
  source: "youtube",
  title,
  artists: ["Some Channel"],
  durationSec: null
});

describe("song requests: links, plays and alerts", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("a YouTube link to a remix is not the original the DJ owns", () => {
    const lib = [track("original", "Avicii", "Levels")];
    expect(matchLibrary(lib, youtube("Avicii - Levels (Skrillex Remix)"))).toBeNull();
  });

  it("a YouTube link to a remix takes the remix when the DJ owns both", () => {
    const lib = [
      track("original", "Avicii", "Levels"),
      track("remix", "Avicii", "Levels (Skrillex Remix)")
    ];
    expect(matchLibrary(lib, youtube("Avicii - Levels (Skrillex Remix)"))).toBe("remix");
  });

  it("requests waiting for rekordbox still go in when the retry falls into another ADD", async () => {
    let up = false;
    const added: string[] = [];
    const rb = new RekordboxPlaylist({
      load: () => ({ enabled: true, playlist: "Party Requests" }),
      save: () => undefined,
      report: () => undefined,
      log: () => undefined,
      retryMs: 50,
      send: async (line) => {
        if (!up) throw new Error("StemMixer did not answer");
        if (line === "PING") return "OK StemMixer 7.2.20";
        await new Promise((r) => setTimeout(r, 150)); // the ADD runs while the retry is due
        added.push(line.split("\t")[1]);
        return "OK 1";
      }
    });
    rb.add(1, "D:\\waiting.mp3");
    await rb.idle();
    up = true;
    rb.add(2, "D:\\new.mp3");
    await new Promise((r) => setTimeout(r, 1000));
    expect(added.sort()).toEqual(["D:\\new.mp3", "D:\\waiting.mp3"]);
  });

  it("a track played last night needs 30 s again tonight", () => {
    const p = new PlayedTonight();
    let t = 1_000_000;
    const deck = [{ songId: "a", playing: true, fader: 1 }];
    for (const end = t + 240_000; t <= end; t += 100) p.update(deck, t); // a 4 min play
    expect(p.has("a", t)).toBe(true);
    t += NIGHT_MS;
    expect(p.has("a", t)).toBe(false);
    p.update(deck, t);
    p.update(deck, t + 100); // a tenth of a second audible
    expect(p.has("a", t + 100)).toBe(false);
  });

  it("the request card stays away when the DJ saw the list before it was shown", async () => {
    vi.useFakeTimers();
    const overlay = new RequestOverlay();
    overlay.notify({ id: 1, source: "library", title: "Levels", artists: ["Avicii"] });
    await vi.advanceTimersByTimeAsync(1000);
    overlay.clear(); // the Song Requests tab read the list
    lookup.done(null, "960,540");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(win.visible).toBe(false);
  });

  it("an Apple Music lookup refused once (403, too many calls) works later", async () => {
    const song = { source: "apple" as const, id: "1", url: "", tag: "am-1", country: "us" };
    const ok = { results: [{ wrapperType: "track", trackName: "Levels", artistName: "Avicii" }] };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 403 }))
      .mockImplementation(async () => new Response(JSON.stringify(ok)));
    vi.stubGlobal("fetch", fetch);
    await getMeta(song);
    expect(await getMeta(song)).toMatchObject({ title: "Levels" });
  });

  it("finds a Spotify song again after one answer without its data", async () => {
    const id = "4uLU6hMCjMI75M1A2tKUQC";
    const entity = { name: "Song", artists: [{ name: "A" }] };
    const page = (e?: object) =>
      new Response(
        `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { state: { data: { entity: e } } } } })}</script>`
      );
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(page()).mockResolvedValue(page(entity)));
    const song = (await parseInput(`https://open.spotify.com/track/${id}`)) as ParsedSong;
    expect(await getMeta(song)).toEqual({ notFound: true });
    expect(await getMeta(song)).toMatchObject({ title: "Song" });
    vi.unstubAllGlobals();
  });

  it("finds a song with a typographic apostrophe", () => {
    const lib = [track("1", "Journey", "Don’t Stop Believin’")];
    expect(searchCatalog(lib, { q: "don't stop", now: null, offset: 0, limit: 30 }).total).toBe(1);
  });

  it("downloads a song whose artist's name is a version word", () => {
    const song = { title: "Lightning Crashes", artists: ["Live"], durationSec: 326 };
    const filter = searchArgs(song, 600).args[3];
    const banned = /title!~='\(\?i\)(.*?)' &/.exec(filter)![1];
    expect("Live - Lightning Crashes (Official Video)").not.toMatch(new RegExp(banned, "i"));
  });
});
