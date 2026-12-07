import { defaultConfig } from "@backend/nest/features/remix-digest/digest.schemas";
import { describe, expect, it } from "vitest";
import {
  DAY_MS,
  detectType,
  evaluateCandidate,
  matchesSeed,
  parseRemixer,
  type RawTrack
} from "@backend/nest/features/remix-digest/lib/candidate";
import { parseCsv } from "@backend/nest/features/remix-digest/lib/csv";
import { detectDownload } from "@backend/nest/features/remix-digest/lib/download";
import { playsPerDay, tasteMultiplier } from "@backend/nest/features/remix-digest/lib/ranking";
import { nextIntervalDays } from "@backend/nest/features/remix-digest/lib/schedule";
import {
  cleanArtist,
  cleanTitle,
  parseOriginal,
  songSeedKey,
  songSeedQuery
} from "@backend/nest/features/remix-digest/lib/text";

const s = defaultConfig;
const now = new Date("2026-11-29T12:00:00Z");

function track(over: Partial<RawTrack> = {}): RawTrack {
  return {
    id: "1",
    title: "Fred again.. - Delilah (Someone Bootleg)",
    uploader: "someone",
    uploaderId: "42",
    permalinkUrl: "https://soundcloud.com/someone/delilah",
    artworkUrl: null,
    description: null,
    genre: "House",
    tags: "",
    durationMs: 200_000,
    uploadedAt: new Date(now.getTime() - 5 * DAY_MS),
    plays: 20_000,
    likes: 100,
    reposts: 10,
    comments: 1,
    downloadable: false,
    purchaseUrl: "https://hypeddit.com/track/abc",
    ...over
  };
}

const seed = {
  kind: "song" as const,
  artist: "Fred again..",
  title: "Delilah (pull me out of this)"
};

describe("text", () => {
  it("cleans artists and titles", () => {
    expect(cleanArtist("Drake Featuring Future")).toBe("Drake");
    expect(cleanArtist("Lil Nas X Featuring Billy Ray Cyrus")).toBe("Lil Nas X");
    expect(cleanTitle("Delilah (pull me out of this) [Extended]")).toBe("Delilah");
    expect(songSeedQuery("Drake Featuring Future", "Way 2 Sexy")).toBe("Drake Way 2 Sexy");
    expect(songSeedQuery("Justice, Tame Impala & SZA", "Flower In A Hurricane")).toBe(
      "Justice Flower In A Hurricane"
    );
    expect(songSeedKey("Beyoncé", "Halo")).toBe("song:beyonce|halo");
  });
  it("parses the original from a remix title", () => {
    expect(parseOriginal("Daft Punk - One More Time (X Remix)")).toEqual({
      artist: "Daft Punk",
      title: "One More Time"
    });
    expect(parseOriginal("No dash here")).toBeNull();
  });
});

describe("type + remixer", () => {
  it("detects types by priority and ignores original/extended mix", () => {
    expect(detectType("Song (X Bootleg Mix)", s.remixKeywords, s.notRemixPhrases)).toBe("bootleg");
    expect(detectType("Song (Original Mix)", s.remixKeywords, s.notRemixPhrases)).toBeNull();
    expect(detectType("Song (Radio Edit)", s.remixKeywords, s.notRemixPhrases)).toBeNull();
    expect(detectType("A x B Mash-Up", s.remixKeywords, s.notRemixPhrases)).toBe("mashup");
    expect(detectType("Song (X Remix)", s.remixKeywords, s.notRemixPhrases)).toBe("remix");
    expect(detectType("Editorial", s.remixKeywords, s.notRemixPhrases)).toBeNull();
  });
  it("parses remixer", () => {
    expect(parseRemixer("Song (John Summit Remix)")).toBe("John Summit");
    expect(parseRemixer("Song [Mau P Edit]")).toBe("Mau P");
    expect(parseRemixer("Song (Extended Mix)")).toBeNull();
  });
});

describe("download detection", () => {
  const opts = { downloadHosts: s.downloadHosts, nonDownloadHosts: s.nonDownloadHosts };
  const base = {
    permalinkUrl: "https://soundcloud.com/x/y",
    downloadable: false,
    purchaseUrl: null,
    description: null
  };
  it("native first", () => {
    expect(
      detectDownload({ ...base, downloadable: true, purchaseUrl: "https://beatport.com/x" }, opts)
        ?.source
    ).toBe("SoundCloud");
  });
  it("any buy button except streaming/social", () => {
    expect(
      detectDownload({ ...base, purchaseUrl: "https://www.beatport.com/track/x/1" }, opts)?.source
    ).toBe("Beatport");
    expect(
      detectDownload({ ...base, purchaseUrl: "https://someshop.example/buy" }, opts)?.source
    ).toBe("Someshop");
    expect(
      detectDownload({ ...base, purchaseUrl: "https://open.spotify.com/track/1" }, opts)
    ).toBeNull();
  });
  it("description links on download hosts", () => {
    const d = detectDownload({ ...base, description: "FREE DL: hypeddit.com/abc/song." }, opts);
    expect(d).toEqual({ url: "https://hypeddit.com/abc/song", source: "Hypeddit" });
    expect(detectDownload({ ...base, description: "follow instagram.com/me" }, opts)).toBeNull();
  });
});

describe("evaluateCandidate", () => {
  it("accepts a good track", () => {
    const ev = evaluateCandidate(track(), seed, s, now);
    expect(ev).toMatchObject({ ok: true, type: "bootleg", remixer: "Someone" });
  });
  it("rejects blocklist, duration, non-downloadable, unrelated, old low plays", () => {
    expect(evaluateCandidate(track({ title: "Delilah (Nightcore Remix)" }), seed, s, now).ok).toBe(
      false
    );
    expect(evaluateCandidate(track({ durationMs: 60_000 }), seed, s, now).ok).toBe(false);
    expect(evaluateCandidate(track({ purchaseUrl: null }), seed, s, now).ok).toBe(false);
    expect(evaluateCandidate(track({ title: "Other Song (X Remix)" }), seed, s, now).ok).toBe(
      false
    );
    const old = track({ uploadedAt: new Date(now.getTime() - 60 * DAY_MS), plays: 3000 });
    expect(evaluateCandidate(old, seed, s, now)).toEqual({ ok: false, reason: "too few plays" });
  });
  it("keeps young low-play tracks for later snapshots", () => {
    expect(evaluateCandidate(track({ plays: 100 }), seed, s, now).ok).toBe(true);
  });
  it("short seed titles need the artist, long ones need the phrase", () => {
    const likeMe = { kind: "song" as const, artist: "Future", title: "LIKE ME" };
    expect(matchesSeed({ title: "GREG 99 - Freak Like Me (Edit)", uploader: "greg" }, likeMe)).toBe(
      false
    );
    expect(matchesSeed({ title: "Future - Like Me (X Remix)", uploader: "x" }, likeMe)).toBe(true);
    const long = { kind: "song" as const, artist: "Olivia Dean", title: "Man I Need" };
    expect(
      matchesSeed({ title: "Man I Need (Lost Kings Remix)", uploader: "lost kings" }, long)
    ).toBe(true);
    expect(matchesSeed({ title: "I Need A Man (Remix)", uploader: "x" }, long)).toBe(false);
  });
  it("matchesSeed allows genre seeds", () => {
    expect(
      matchesSeed(
        { title: "anything", uploader: "x" },
        { kind: "genre", artist: null, title: null }
      )
    ).toBe(true);
  });
});

describe("ranking + schedule", () => {
  it("plays per day since upload, at least one day", () => {
    expect(playsPerDay(5000, new Date(now.getTime() - 10 * DAY_MS), now)).toBe(500);
    expect(playsPerDay(5000, now, now)).toBe(5000);
  });
  it("taste multiplier clamps", () => {
    expect(tasteMultiplier(0, 0.25)).toBe(1);
    expect(tasteMultiplier(100, 0.25)).toBe(3);
    expect(tasteMultiplier(-100, 0.25)).toBe(0.2);
  });
  it("pushes back empty / disliked seeds", () => {
    expect(nextIntervalDays("billboard", 0, 0, 0)).toBe(50);
    expect(nextIntervalDays("liked", 2, 0, 0)).toBe(21);
    expect(nextIntervalDays("genre", 0, 0, 3)).toBe(9);
    expect(nextIntervalDays("billboard", 5, 0, 5)).toBe(180);
  });
});

describe("csv", () => {
  it("handles quotes", () => {
    expect(parseCsv('a,b\n"x, y","he said ""hi"""\n')).toEqual([
      ["a", "b"],
      ["x, y", 'he said "hi"']
    ]);
  });
});
