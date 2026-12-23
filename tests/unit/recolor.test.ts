import type { Region, Rgb } from "@backend/nest/features/led/led.types";
import { InMemoryTimelineRepository } from "@backend/nest/features/led/timeline.repository";
import { recolorRegions, showColors, usesColors } from "@render/utils/recolor";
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

describe("edit stats (LedService)", () => {
  it("counts kept, replaced and chosen effects per section kind, and forgets on reset", async () => {
    const { LedService } = await import("@backend/nest/features/led/led.service");
    const service = Object.create(LedService.prototype) as InstanceType<typeof LedService>;
    (service as unknown as { timeline: InMemoryTimelineRepository }).timeline =
      new InMemoryTimelineRepository();
    service.recordEdits([
      { kind: "drop", as: "replaced", effect: "Fest Bars" },
      { kind: "drop", as: "chosen", effect: "Fest Laser" },
      { kind: "drop", as: "chosen", effect: "Fest Laser" }
    ]);
    expect(service.getEditStats().chosen.drop).toEqual({ "Fest Laser": 2 });
    expect(service.getEditStats().replaced.drop).toEqual({ "Fest Bars": 1 });
    expect(service.resetEditStats()).toEqual({ kept: {}, replaced: {}, chosen: {} });
  });
});
