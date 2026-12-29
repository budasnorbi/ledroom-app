import type { Region, Rgb } from "@backend/nest/features/led/led.types";
import { InMemoryTimelineRepository } from "@backend/nest/features/led/timeline.repository";
import { hueGap, hueOf, newPair } from "@backend/nest/features/led/song-palette";
import {
  recolorRegions,
  showColors,
  unifyColors,
  usedColors,
  usesColors
} from "@render/utils/recolor";
import { describe, expect, it } from "vitest";

const RED: Rgb = [255, 0, 0];
const BLUE: Rgb = [0, 0, 255];
const BLACK: Rgb = [0, 0, 0];
const WHITE: Rgb = [255, 255, 255];
const PINK: Rgb = [255, 0, 170];
const CYAN: Rgb = [0, 255, 255];

const region = (id: string, col: [Rgb, Rgb, Rgb]): Region =>
  ({
    id,
    songId: "s",
    label: id,
    startMs: 0,
    endMs: 1,
    effect: { col }
  }) as Region;

describe("recolorRegions", () => {
  it("counts picked colors as the show's only while it has all of them", () => {
    const show = [region("a", [RED, BLACK, BLUE])];
    expect(usesColors(show, [RED, BLUE])).toBe(true);
    expect(usesColors(show, [PINK, BLUE])).toBe(false);
  });

  it("recolors color curves too", () => {
    const r = {
      ...region("a", [RED, BLACK, BLUE]),
      automation: {
        col0: [
          { t: 0, v: RED, bend: 0 },
          { t: 9, v: WHITE, bend: 0 }
        ]
      }
    } as Region;
    const { a } = recolorRegions({ a: r }, [RED, BLUE], [PINK, CYAN]);
    expect(a.automation!.col0!.map((k) => k.v)).toEqual([PINK, WHITE]);
  });
});

describe("new colors", () => {
  it("puts every region in the two colors, also ones left in older colors", () => {
    const VIOLET: Rgb = [115, 0, 255];
    const curve = {
      ...region("c", [CYAN, BLACK, BLACK]),
      automation: { col0: [CYAN, [8, 200, 255], WHITE].map((v, t) => ({ t, v, bend: 0 })) }
    } as Region;
    const show = {
      a: region("a", [PINK, BLACK, CYAN]),
      old: region("old", [VIOLET, WHITE, [0, 89, 255]]),
      c: curve
    };
    const out = unifyColors(show, [PINK, CYAN], [RED, BLUE]);
    expect(out.a.effect.col).toEqual([RED, BLACK, BLUE]);
    expect(out.old.effect.col).toEqual([RED, WHITE, BLUE]);
    expect(usedColors([out.c])).toEqual([BLUE, BLACK, WHITE]);
  });

  it("are a pair no other song has, clearly other than the song's own", () => {
    const used: [Rgb, Rgb][] = [];
    for (let i = 0; i < 20; i++) {
      const [main, accent] = newPair(used, [PINK, CYAN]);
      const pairs = used.flatMap(([m, a]) => [`${m} ${a}`, `${a} ${m}`]);
      expect(pairs).not.toContain(`${main} ${accent}`);
      expect(hueGap(hueOf(main).h, hueOf(accent).h)).toBeGreaterThan(59);
      expect(hueGap(hueOf(main).h, hueOf(PINK).h)).toBeGreaterThan(29);
      used.push([main, accent]);
    }
  });

  it("keep changing when asked again and again, not back and forth between two pairs", () => {
    const used: [Rgb, Rgb][] = [
      [RED, BLUE],
      [PINK, CYAN],
      [
        [128, 0, 255],
        [255, 128, 0]
      ]
    ];
    let now: [Rgb, Rgb] = [PINK, CYAN];
    const seen = new Set<string>();
    for (let i = 0; i < 40; i++) {
      now = newPair(used, now);
      seen.add(now.join(" "));
    }
    expect(seen.size).toBeGreaterThan(20);
  });
});

describe("showColors", () => {
  it("finds the show's main and accent, leaving out black and white", () => {
    const regions = [
      region("a", [RED, BLACK, BLUE]),
      region("b", [RED, WHITE, BLUE]),
      region("c", [RED, BLACK, RED])
    ];
    expect(showColors(regions)).toEqual([RED, BLUE]);
  });

  it("is null for a show without color", () => {
    expect(showColors([region("a", [WHITE, BLACK, BLACK])])).toBeNull();
  });
});

describe("recolorRegions", () => {
  it("swaps the show's colors, keeps black, white and other colors", () => {
    const green: Rgb = [0, 255, 0];
    const regions = {
      a: region("a", [RED, BLACK, BLUE]),
      b: region("b", [WHITE, BLACK, green])
    };
    const out = recolorRegions(regions, [RED, BLUE], [PINK, CYAN]);
    expect(out.a.effect.col).toEqual([PINK, BLACK, CYAN]);
    expect(out.b).toBe(regions.b);
  });
});

describe("song settings (repository)", () => {
  it("keeps a song's palette and review", () => {
    const repo = new InMemoryTimelineRepository();
    expect(repo.getSongSettings("1")).toBeNull();
    repo.saveSongSettings({ songId: "1", palette: [RED, BLUE], review: "approved" });
    expect(repo.getSongSettings("1")).toEqual({
      songId: "1",
      palette: [RED, BLUE],
      review: "approved"
    });
    expect(repo.listSongSettings()).toHaveLength(1);
  });
});
