import { describe, expect, it } from "vitest";
import { searchArgs } from "@backend/nest/features/song-request/sources";

interface Video {
  title: string;
  duration: number;
}

/** Evaluates one yt-dlp --match-filters string the way yt-dlp does, for the operators used. */
function passes(filter: string, v: Video): boolean {
  return filter.split(" & ").every((part) => {
    const re = /^title(!?)~='\(\?i\)(.*)'$/.exec(part);
    if (re) return new RegExp(re[2], "i").test(v.title) !== (re[1] === "!");
    const d = /^duration([<>])(\d+)$/.exec(part)!;
    return d[1] === "<" ? v.duration < Number(d[2]) : v.duration > Number(d[2]);
  });
}

/** The first video either filter lets through, in search order (yt-dlp with --max-downloads 1). */
function pick(song: Parameters<typeof searchArgs>[0], videos: Video[]): string | undefined {
  const { args } = searchArgs(song, 600);
  const filters = args.filter((_, i) => args[i - 1] === "--match-filters");
  return videos.find((v) => filters.some((f) => passes(f, v)))?.title;
}

const LEVELS = { title: "Levels", artists: ["Avicii"], durationSec: 199 };

describe("YouTube search for Spotify / Apple Music songs", () => {
  it("searches for the extended mix first, then the song itself", () => {
    const { name, args } = searchArgs(LEVELS, 600);
    expect(name).toBe("Avicii - Levels");
    expect(args.slice(-2)).toEqual([
      "ytsearch10:Avicii - Levels extended mix",
      "ytsearch10:Avicii - Levels"
    ]);
  });

  it("takes the extended mix, else the radio edit, and skips unwanted versions", () => {
    expect(
      pick(LEVELS, [
        { title: "Avicii - Levels (Nightcore Extended Mix)", duration: 300 },
        { title: "Avicii - Levels (Live at Ultra)", duration: 210 },
        { title: "Avicii - Levels (Extended Mix)", duration: 330 }
      ])
    ).toBe("Avicii - Levels (Extended Mix)");
    expect(
      pick(LEVELS, [
        { title: "Avicii - Levels (Sped Up)", duration: 150 },
        { title: "Avicii - Levels 1 Hour", duration: 3500 },
        { title: "Avicii - Levels", duration: 200 }
      ])
    ).toBe("Avicii - Levels");
  });

  it("wants the song's own title and a radio edit near the store's length", () => {
    expect(
      pick(LEVELS, [
        { title: "Avicii - Wake Me Up (Extended Mix)", duration: 300 },
        { title: "Avicii - Levels (Full Album Mix)", duration: 590 }
      ])
    ).toBeUndefined();
  });

  it("allows a version the request itself names", () => {
    const remix = { title: "Levels - Skrillex Remix", artists: ["Avicii"], durationSec: 240 };
    expect(pick(remix, [{ title: "Avicii - Levels (Skrillex Remix)", duration: 245 }])).toBe(
      "Avicii - Levels (Skrillex Remix)"
    );
  });

  it("lifts a version ban only on whole words: 'Recovery' does not ask for cover versions", () => {
    const recovery = { title: "Recovery", artists: ["Eminem"], durationSec: null };
    expect(
      pick(recovery, [{ title: "Eminem - Recovery (Acoustic Cover)", duration: 300 }])
    ).toBeUndefined();
    const live = { title: "Live at Wembley", artists: ["Queen"], durationSec: null };
    expect(pick(live, [{ title: "Queen - Live at Wembley", duration: 300 }])).toBe(
      "Queen - Live at Wembley"
    );
  });
});
