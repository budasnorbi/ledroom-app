import { describe, expect, it } from "vitest";
import type { RawTrack } from "@backend/nest/features/remix-digest/lib/candidate";
import { defaultConfig } from "@backend/nest/features/remix-digest/digest.schemas";
import {
  closeMatches,
  toFeedItem,
  decodeEntities,
  parseTracklist,
  parseTracklistId
} from "@backend/nest/features/remix-digest/lib/playlist";

const urlTrack = (over: Partial<RawTrack> = {}): RawTrack => ({
  id: "1",
  title: "Song",
  uploader: "Artist",
  uploaderId: "u1",
  permalinkUrl: "https://soundcloud.com/artist/song",
  artworkUrl: null,
  description: null,
  genre: null,
  tags: "",
  durationMs: 200_000,
  uploadedAt: new Date("2026-01-01T00:00:00Z"),
  plays: 1000,
  likes: 10,
  reposts: 0,
  comments: 0,
  downloadable: true,
  purchaseUrl: null,
  ...over
});

describe("parseTracklistId", () => {
  it("extracts the id from a full URL", () => {
    expect(
      parseTracklistId(
        "https://www.1001tracklists.com/tracklist/22sjqtjt/james-hype-project-1000-los-angeles-united-states-2026-12-02.html"
      )
    ).toBe("22sjqtjt");
  });

  it("accepts a bare path and a raw id", () => {
    expect(parseTracklistId("/tracklist/22sjqtjt.html")).toBe("22sjqtjt");
    expect(parseTracklistId(" 22sjqtjt ")).toBe("22sjqtjt");
  });

  it("rejects anything else", () => {
    expect(parseTracklistId("https://soundcloud.com/foo")).toBeNull();
    expect(parseTracklistId("")).toBeNull();
    expect(parseTracklistId("has spaces")).toBeNull();
  });
});

describe("decodeEntities", () => {
  it("decodes the entities 1001tracklists emits", () => {
    expect(decodeEntities("Tom &amp; Jerry &quot;X&quot; &lt;Y&gt; &#39;Z&#39;")).toBe(
      "Tom & Jerry \"X\" <Y> 'Z'"
    );
  });

  it("leaves unknown entities alone", () => {
    expect(decodeEntities("&nbsp;")).toBe("&nbsp;");
  });
});

const PAGE = `
<html><head>
<meta itemprop="name" content="James Hype @ Project 1000, Los Angeles, United States 2026-12-02">
</head><body>
<div id="tlp0_content" itemprop="tracks" itemscope itemtype="http://schema.org/MusicRecording">
<meta itemprop="name" content="Vato Gonzalez ft. Foreign Beggars - Badman Riddim (Jump)"><meta itemprop="byArtist" content="Vato Gonzalez">
</div>
<div id="tlp1_content" itemprop="tracks" itemscope itemtype="http://schema.org/MusicRecording">
<meta itemprop="name" content="Michael Buffer - Let&#39;s Get Ready To Rumble"><meta itemprop="byArtist" content="Michael Buffer">
</div>
<div id="tlp2_content" class="fontL" > <span class="trackValue" id="tr_2"> <span>ID</span><span> - </span><span>ID</span> </span> </div>
</body></html>`;

describe("parseTracklist", () => {
  it("reads the playlist title and every identified track", () => {
    const p = parseTracklist(PAGE);
    expect(p.title).toBe("James Hype @ Project 1000, Los Angeles, United States 2026-12-02");
    expect(p.tracks).toEqual([
      { artist: "Vato Gonzalez", title: "Badman Riddim (Jump)" },
      { artist: "Michael Buffer", title: "Let's Get Ready To Rumble" }
    ]);
  });

  it("falls back to a generic title when the meta is missing", () => {
    expect(parseTracklist("<div></div>").title).toBe("Tracklist");
  });
});

describe("closeMatches", () => {
  const want = { artist: "James Hype", title: "Hit That Switch" };

  it("keeps every close version, closest first, and drops unrelated titles", () => {
    const m = closeMatches(
      want,
      [
        urlTrack({ id: "x", title: "Some Other Track" }),
        urlTrack({ id: "a", title: "Hit That Switch (Original Mix)" }),
        urlTrack({ id: "b", title: "Hit That Switch", uploader: "James Hype" })
      ],
      0
    );
    expect(m.map((x) => x.track.id)).toEqual(["b", "a"]);
  });

  it("applies the feed's play minimum (plays > minPlays)", () => {
    const m = closeMatches(
      want,
      [
        urlTrack({ id: "low", title: "Hit That Switch", plays: 35_000 }),
        urlTrack({ id: "high", title: "Hit That Switch", plays: 35_001 })
      ],
      35_000
    );
    expect(m.map((x) => x.track.id)).toEqual(["high"]);
  });

  it("returns nothing for an empty result list", () => {
    expect(closeMatches({ artist: "A", title: "B" }, [], 0)).toEqual([]);
  });
});

describe("toFeedItem", () => {
  it("shapes a search result as an unrated feed card", () => {
    const now = new Date("2026-01-11T00:00:00Z");
    const item = toFeedItem(
      { track: urlTrack({ title: "Song (DJ X Remix)", plays: 5000 }), score: 0.9 },
      defaultConfig,
      now
    );
    expect(item).toMatchObject({
      type: "remix",
      remixer: "DJ X",
      ageDays: 10,
      playsPerDay: 500,
      score: 0.9,
      state: "new",
      downloadSource: "SoundCloud"
    });
  });

  it("leaves the download link empty when there is none", () => {
    const item = toFeedItem(
      { track: urlTrack({ downloadable: false }), score: 1 },
      defaultConfig,
      new Date("2026-01-02T00:00:00Z")
    );
    expect(item.downloadUrl).toBe("");
    expect(item.type).toBe("original");
  });
});
