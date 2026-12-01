import { afterEach, describe, expect, it, vi } from "vitest";
import type { SpotifyResult } from "song-request";
import {
  bestMatch,
  nightOf,
  playlistName,
  searchQuery,
  songFromVideo,
  type SpotifyTrack
} from "@backend/nest/features/song-request/spotify-match";
import {
  keyGroup,
  playlistOrder,
  SpotifyRequests,
  type SpotifyStored
} from "@backend/nest/features/song-request/spotify-requests";

const t = (name: string, artist: string, sec: number, id = name): SpotifyTrack => ({
  uri: `spotify:track:${id.replace(/\W/g, "")}`,
  name,
  artists: [{ name: artist }],
  duration_ms: sec * 1000
});

describe("spotify matching", () => {
  it("keeps a party past midnight on its evening", () => {
    expect(nightOf(new Date(2026, 11, 5, 23, 0))).toBe("2026-12-05");
    expect(nightOf(new Date(2026, 11, 6, 3, 30))).toBe("2026-12-05");
    expect(nightOf(new Date(2026, 11, 6, 12, 0))).toBe("2026-12-06");
    expect(playlistName(" Club X ", new Date(2026, 11, 6, 2))).toBe("Club X 2026-12-05");
    expect(playlistName("", new Date(2026, 11, 6, 20))).toBe("Party Requests 2026-12-06");
  });

  it("reads artist and title out of video titles", () => {
    expect(songFromVideo("Avicii - Levels (Official Video)", "AviciiOfficialVEVO")).toMatchObject({
      artists: ["Avicii"],
      title: "Levels"
    });
    expect(songFromVideo("Levels [Lyrics]", "Avicii - Topic")).toMatchObject({
      artists: ["Avicii"],
      title: "Levels"
    });
    expect(songFromVideo("Strobe", "deadmau5VEVO")).toMatchObject({ artists: ["deadmau5"] });
  });

  it("searches by exact fields", () => {
    expect(
      searchQuery({ title: "Wake Me Up (Radio Edit)", artists: ["Avicii"], durationSec: null })
    ).toBe('track:"wake me up" artist:"avicii"');
  });

  it("takes the right song, within 15 % of the length", () => {
    const want = { title: "Levels", artists: ["Avicii"], durationSec: 200 };
    const live = t("Levels - Live", "Avicii", 420, "live");
    const cover = t("Levels", "Karaoke Band", 199, "cover");
    const right = t("Levels - Radio Edit", "Avicii", 199, "radio");
    const exact = t("Levels", "Avicii", 203, "exact");
    expect(bestMatch([live, cover, right, exact], want)?.uri).toBe("spotify:track:exact");
    expect(bestMatch([live, cover], want)).toBeNull();
    // without a known length any version of the title by the artist will do
    expect(bestMatch([live], { ...want, durationSec: null })).toBeNull(); // "live" is an extra word
    expect(bestMatch([exact], { title: "Levels", artists: [], durationSec: null })?.uri).toBe(
      "spotify:track:exact"
    );
    expect(
      bestMatch([t("Beyoncé Halo", "Beyoncé", 260, "halo")], {
        title: "beyonce halo",
        artists: ["Beyonce"],
        durationSec: null
      })
    ).not.toBeNull();
  });
});

describe("spotify request playlist", () => {
  afterEach(() => vi.unstubAllGlobals());

  function fakeSpotify(searchResults: SpotifyTrack[]) {
    const calls: { method: string; url: string; body?: unknown }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
        calls.push({ method, url, body });
        const json = (data: unknown, status = 200) =>
          new Response(JSON.stringify(data), {
            status,
            headers: { "content-type": "application/json" }
          });
        if (url.endsWith("/api/token")) {
          return json({ access_token: "acc", expires_in: 3600, refresh_token: "new-refresh" });
        }
        if (url.includes("/search?")) return json({ tracks: { items: searchResults } });
        if (url.includes("/tracks/")) {
          return json(t("Levels", "Avicii", 200, `linked${url.split("/tracks/")[1]}`));
        }
        if (url.endsWith("/me/playlists")) {
          return json({
            id: "pl1",
            external_urls: { spotify: "https://open.spotify.com/playlist/pl1" }
          });
        }
        if (url.includes("/playlists/pl1/items")) return json({ snapshot_id: "x" });
        return json({ error: { message: "unexpected" } }, 500);
      })
    );
    return calls;
  }

  function make() {
    let stored: SpotifyStored = {
      clientId: "0123456789abcdef0123456789abcdef",
      party: "Club X",
      enabled: true,
      token: "plain:old-refresh"
    };
    const reports: [number, SpotifyResult][] = [];
    const sp = new SpotifyRequests({
      load: () => stored,
      save: (s) => (stored = s),
      encrypt: (s) => `plain:${s}`,
      decrypt: (s) => s.replace(/^plain:/, ""),
      report: (id, r) => reports.push([id, r]),
      log: () => undefined,
      now: () => new Date(2026, 11, 6, 1, 0)
    });
    return { sp, reports, stored: () => stored };
  }

  const song = (id: number, over: Partial<Parameters<SpotifyRequests["add"]>[0]> = {}) => ({
    id,
    source: "library" as const,
    tag: `rb-${id}`,
    title: "Levels",
    artists: ["Avicii"],
    durationSec: null,
    key: null,
    ...over
  });

  it("makes tonight's playlist once and adds each song once", async () => {
    const calls = fakeSpotify([t("Levels", "Avicii", 200, "levels")]);
    const { sp, reports, stored } = make();
    sp.add(song(1));
    sp.add(song(2, { source: "apple", tag: "am-9" })); // same song again: not added twice
    sp.add(song(3, { source: "spotify", tag: "sp-6sQ6vkE5WqCjsYJgYQ4Gg0" }));
    await sp.idle();

    const creates = calls.filter((c) => c.url.endsWith("/me/playlists"));
    expect(creates).toHaveLength(1);
    expect(creates[0].body).toMatchObject({ name: "Club X 2026-12-05", public: false });
    const adds = calls.filter((c) => c.url.includes("/items")).map((c) => c.body);
    expect(adds).toEqual([
      { uris: ["spotify:track:levels"] },
      { uris: ["spotify:track:linked6sQ6vkE5WqCjsYJgYQ4Gg0"] }
    ]);
    expect(reports.map(([id, r]) => [id, r.status])).toEqual([
      [1, "added"],
      [2, "added"],
      [3, "added"]
    ]);
    // the rotated refresh token is kept
    expect(stored().token).toBe("plain:new-refresh");
    expect(sp.status().playlist).toMatchObject({ name: "Club X 2026-12-05", count: 2 });
  });

  it("takes a hidden request's track out of tonight's playlist", async () => {
    const calls = fakeSpotify([t("Levels", "Avicii", 200, "levels")]);
    const { sp } = make();
    sp.add(song(1));
    sp.remove("spotify:track:levels");
    sp.remove("spotify:track:never-added"); // not in the playlist: nothing to do
    await sp.idle();
    const deletes = calls.filter((c) => c.method === "DELETE");
    expect(deletes).toEqual([
      {
        method: "DELETE",
        url: "https://api.spotify.com/v1/playlists/pl1/items",
        body: { items: [{ uri: "spotify:track:levels" }] }
      }
    ]);
    expect(sp.status().playlist.count).toBe(0);
  });

  it("keeps songs in key first, then by votes", () => {
    const e = (uri: string, key: string | null, votes: number, at: number) => ({
      uri,
      ids: [at],
      key,
      votes,
      at
    });
    const entries = [
      e("clash-popular", "3B", 5, 1),
      e("unknown", null, 1, 2),
      e("in-key", "9A", 1, 3),
      e("in-key-voted", "8A", 2, 4)
    ];
    expect(playlistOrder(entries, "8A").map((x) => x.uri)).toEqual([
      "in-key-voted",
      "in-key",
      "unknown",
      "clash-popular"
    ]);
    // nothing playing: votes, then arrival
    expect(playlistOrder(entries, null).map((x) => x.uri)).toEqual([
      "clash-popular",
      "in-key-voted",
      "unknown",
      "in-key"
    ]);
    expect(keyGroup("8A", "8B")).toBe(0);
  });

  it("moves a voted song up on Spotify", async () => {
    const calls = fakeSpotify([]);
    const { sp } = make();
    sp.add(song(1, { source: "spotify", tag: "sp-a" }));
    sp.add(song(2, { source: "spotify", tag: "sp-b" }));
    await sp.idle();
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(0);
    sp.vote(2, 3);
    await sp.idle();
    expect(calls.filter((c) => c.method === "PUT").map((c) => c.body)).toEqual([
      { range_start: 1, insert_before: 0 }
    ]);
  });

  it("reports songs it can't find", async () => {
    fakeSpotify([t("Something Else", "Other", 200)]);
    const { sp, reports } = make();
    sp.add(song(1));
    await sp.idle();
    expect(reports).toEqual([[1, { status: "not-found" }]]);
  });

  it("does nothing while switched off or not connected", async () => {
    const calls = fakeSpotify([]);
    const { sp } = make();
    sp.configure({ enabled: false });
    sp.add(song(1));
    sp.configure({ enabled: true, clientId: "ffffffffffffffffffffffffffffffff" }); // new app: log in again
    expect(sp.status().connected).toBe(false);
    sp.add(song(2));
    await sp.idle();
    expect(calls).toHaveLength(0);
  });
});
