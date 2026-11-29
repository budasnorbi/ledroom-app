import { cyclePosition, laneValue } from "@backend/nest/features/led/automation";
import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { RegionSchema } from "@backend/nest/features/led/led.schemas";
import type { Automation, Region, Rgb, WledEffect } from "@backend/nest/features/led/led.types";
import {
  applyLook,
  lookForKind,
  lookFromRegion,
  lookPalette,
  orderedLooks,
  SavedLookSchema,
  SavedLooksSchema,
  stretchAutomation,
  type LookTarget,
  type SavedLook
} from "@backend/nest/features/led/look-library";
import {
  applyLookTo,
  bankPalette,
  dressFromBank,
  freeLookName,
  lookTargets
} from "@render/utils/effect-bank";
import { describe, expect, it } from "vitest";

const RED: Rgb = [255, 0, 0];
const CYAN: Rgb = [0, 255, 255];
const BLUE: Rgb = [0, 0, 255];
const PINK: Rgb = [255, 0, 200];
const BLACK: Rgb = [0, 0, 0];
const WHITE: Rgb = [255, 255, 255];

const effect = (extra: Partial<WledEffect> = {}): WledEffect => ({
  ...DEFAULT_WLED_EFFECT,
  fx: 7,
  col: [RED, BLACK, CYAN],
  ...extra
});

const region = (
  id: string,
  startMs: number,
  endMs: number,
  extra: Partial<Region> = {}
): Region => ({
  id,
  songId: "s",
  label: "Drop",
  startMs,
  endMs,
  deviceId: "d",
  segId: 0,
  effect: effect(),
  ...extra
});

/** 120 BPM: a beat every 500 ms, bars from 0. */
const grid = {
  bpm: 120,
  beatTimesMs: Array.from({ length: 256 }, (_, i) => i * 500),
  firstBarMs: 0
};
const NAMES = ["Solid", "Fest Strobe", "Fest Comet"];
const target = (extra: Partial<LookTarget> = {}): LookTarget => ({
  effects: NAMES,
  palette: [BLUE, PINK],
  grid,
  ...extra
});

const saved = (
  source: Region,
  extra: Partial<SavedLook> = {},
  palette: [Rgb, Rgb] | null = [RED, CYAN]
) => ({
  ...lookFromRegion(
    source,
    { id: "l1", name: "Big strobe", kind: "drop", effectName: "Fest Strobe" },
    palette
  ),
  ...extra
});

describe("lookFromRegion (saving a region's look)", () => {
  it("keeps the effect, its settings and curves, and how long the region was", () => {
    const automation: Automation = {
      bri: [
        { t: 0, v: 0, bend: 0 },
        { t: 8000, v: 255, bend: 0 }
      ]
    };
    const look = saved(
      region("a", 4000, 12000, { effect: effect({ ix: 200, fadeOut: 2 }), automation })
    );
    expect(look).toMatchObject({ name: "Big strobe", kind: "drop", effectName: "Fest Strobe" });
    expect(look.effect).toMatchObject({ ix: 200, fadeOut: 2, fxName: "Fest Strobe" });
    expect(look.automation).toEqual(automation);
    expect(look.lengthMs).toBe(8000);
    expect(SavedLookSchema.safeParse(look).success).toBe(true);
  });

  it("leaves the melody it followed behind: the notes are the song's", () => {
    const look = saved(
      region("a", 0, 4000, { effect: effect({ follow: "vocals" }), notes: [10, 500] })
    );
    expect(look.effect.follow).toBeUndefined();
    expect(look).not.toHaveProperty("notes");
  });
});

describe("lookPalette (which colors of a look follow the song)", () => {
  it("takes the pair most of the look's colors come from", () => {
    expect(
      lookPalette(effect(), undefined, [
        [BLUE, PINK],
        [RED, CYAN]
      ])
    ).toEqual([RED, CYAN]);
  });

  it("counts the colors of color curves too", () => {
    const automation: Automation = {
      col0: [
        { t: 0, v: BLUE, bend: 0 },
        { t: 1000, v: PINK, bend: 0 }
      ]
    };
    expect(
      lookPalette(effect(), automation, [
        [RED, [9, 9, 9]],
        [BLUE, PINK]
      ])
    ).toEqual([BLUE, PINK]);
  });

  it("is null for a look colored by hand, and without candidates", () => {
    expect(
      lookPalette(effect({ col: [WHITE, BLACK, BLACK] }), undefined, [[RED, CYAN]])
    ).toBeNull();
    expect(lookPalette(effect(), undefined, [null, undefined])).toBeNull();
  });
});

describe("applyLook (a saved look on another region)", () => {
  it("finds the effect by its name on the strip, wherever it is in the list", () => {
    const look = saved(region("a", 0, 4000));
    const there = applyLook(
      look,
      region("b", 0, 4000),
      target({ effects: ["Solid", "x", "y", "Fest Strobe"] })
    );
    expect(there?.effect).toMatchObject({ fx: 3, fxName: "Fest Strobe" });
  });

  it("can't be used on a strip without its effect", () => {
    expect(
      applyLook(saved(region("a", 0, 4000)), region("b", 0, 4000), target({ effects: ["Solid"] }))
    ).toBeNull();
  });

  it("takes the song's colors: main for main, accent for accent, the rest as saved", () => {
    const look = saved(region("a", 0, 4000, { effect: effect({ col: [RED, WHITE, CYAN] }) }));
    expect(applyLook(look, region("b", 0, 4000), target())?.effect.col).toEqual([
      BLUE,
      WHITE,
      PINK
    ]);
  });

  it("keeps its own colors when it has no palette, or the song none", () => {
    const source = region("a", 0, 4000);
    expect(applyLook(saved(source, {}, null), region("b", 0, 4000), target())?.effect.col).toEqual([
      RED,
      BLACK,
      CYAN
    ]);
    expect(
      applyLook(saved(source), region("b", 0, 4000), target({ palette: null }))?.effect.col
    ).toEqual([RED, BLACK, CYAN]);
  });

  it("recolors color curves with the look", () => {
    const automation: Automation = {
      col0: [
        { t: 0, v: RED, bend: 0 },
        { t: 4000, v: WHITE, bend: 0 }
      ]
    };
    const there = applyLook(
      saved(region("a", 0, 4000, { automation })),
      region("b", 0, 4000),
      target()
    );
    expect(there?.automation?.col0?.map((k) => k.v)).toEqual([BLUE, WHITE]);
  });

  it("leaves the region where it is, with its name, strip and layer", () => {
    const b = region("b", 16000, 24000, {
      label: "Second drop",
      deviceId: "other",
      segId: 2,
      allStrips: true,
      layer: 1
    });
    const there = applyLook(saved(region("a", 0, 4000)), b, target());
    expect(there).toMatchObject({
      id: "b",
      label: "Second drop",
      startMs: 16000,
      endMs: 24000,
      deviceId: "other",
      segId: 2,
      allStrips: true,
      layer: 1
    });
    expect(RegionSchema.safeParse(there).success).toBe(true);
  });

  it("replaces the region's old curves, and drops them when the look has none", () => {
    const old: Automation = { ix: [{ t: 0, v: 9, bend: 0 }] };
    const there = applyLook(
      saved(region("a", 0, 4000)),
      region("b", 0, 4000, { automation: old }),
      target()
    );
    expect(there).not.toHaveProperty("automation");
  });

  it("stretches a ramp over the whole region, whatever its length", () => {
    const automation: Automation = {
      bri: [
        { t: 0, v: 0, bend: 0 },
        { t: 8000, v: 255, bend: 0 }
      ]
    };
    const look = saved(region("a", 0, 8000, { automation }));
    const short = applyLook(look, region("b", 0, 2000), target())!;
    expect(laneValue(short.automation!.bri, 0)).toBe(0);
    expect(laneValue(short.automation!.bri, 1000)).toBeCloseTo(127.5);
    expect(laneValue(short.automation!.bri, 2000)).toBe(255);
    const long = applyLook(look, region("c", 0, 32000), target())!;
    expect(laneValue(long.automation!.bri, 16000)).toBeCloseTo(127.5);
  });

  it("fits a period that follows the region to the new length", () => {
    const look = saved(
      region("a", 0, 4000, { effect: effect({ clock: true, periodFit: 2, period: 4 }) })
    );
    // 8000 ms at 120 BPM = 16 beats, two cycles: 8 beats each
    expect(applyLook(look, region("b", 0, 8000), target())?.effect.period).toBeCloseTo(8);
  });

  it("lines the cycles up with the bars where the region starts", () => {
    const look = saved(
      region("a", 0, 4000, { effect: effect({ clock: true, period: 4, phase: 0 }) })
    );
    // starts 2 beats into a bar: half a 4-beat cycle in
    const there = applyLook(look, region("b", 1000, 5000), target())!;
    expect(there.effect.phase).toBeCloseTo(0.5);
    expect(cyclePosition(there.effect, undefined, 500, 1000) % 1).toBeCloseTo(0);
    // a look without a phase gets none
    const plain = saved(region("a", 0, 4000, { effect: effect({ clock: true, period: 4 }) }));
    expect(applyLook(plain, region("b", 1000, 5000), target())?.effect).not.toHaveProperty("phase");
  });

  it("darkens only on an upper layer", () => {
    const look = saved(region("a", 0, 4000, { layer: 1, effect: effect({ blend: "darken" }) }));
    expect(applyLook(look, region("b", 0, 4000), target())?.effect).not.toHaveProperty("blend");
    expect(applyLook(look, region("b", 0, 4000, { layer: 2 }), target())?.effect.blend).toBe(
      "darken"
    );
  });

  it("is the same look again on the region it came from", () => {
    const automation: Automation = {
      bri: [
        { t: 0, v: 40, bend: 0.5 },
        { t: 4000, v: 255, bend: 0 }
      ]
    };
    const source = region("a", 0, 4000, {
      effect: effect({ fx: 1, fxName: "Fest Strobe", ix: 77 }),
      automation
    });
    expect(applyLook(saved(source), source, target({ palette: [RED, CYAN] }))).toEqual(source);
  });
});

describe("stretchAutomation", () => {
  it("returns the curves untouched for the same length", () => {
    const automation: Automation = { ix: [{ t: 0, v: 1, bend: 0 }] };
    expect(stretchAutomation(automation, 4000, 4000, 500)).toBe(automation);
  });

  it("puts the steps of a speed staircase on whole beats", () => {
    const automation: Automation = {
      period: [
        { t: 0, v: 0, bend: 0 },
        { t: 2000, v: -1, bend: 0 },
        { t: 3000, v: -2, bend: 0 }
      ]
    };
    // 4000 -> 3000 ms: steps at 1500 and 2250 ms, on 500 ms beats: 1500 and 2500 (2250 rounds up)
    const lane = stretchAutomation(automation, 4000, 3000, 500).period!;
    expect(lane.map((k) => k.t)).toEqual([0, 1500, 2500]);
    expect(lane.every((k) => k.t % 500 === 0 && k.t < 3000)).toBe(true);
  });

  it("merges steps that land on the same beat: the later one wins", () => {
    const automation: Automation = {
      period: [
        { t: 0, v: 0, bend: 0 },
        { t: 3000, v: -1, bend: 0 },
        { t: 3500, v: -2, bend: 0 }
      ]
    };
    // squeezed to an eighth: both steps round onto beat 1 (500 ms)
    const lane = stretchAutomation(automation, 4000, 1000, 500).period!;
    expect(lane.map((k) => [k.t, k.v])).toEqual([
      [0, 0],
      [500, -2]
    ]);
  });

  it("stretches smooth curves without snapping them", () => {
    const automation: Automation = {
      bri: [
        { t: 0, v: 0, bend: 0 },
        { t: 1300, v: 255, bend: 0.3 }
      ]
    };
    expect(stretchAutomation(automation, 2600, 5200, 500).bri).toEqual([
      { t: 0, v: 0, bend: 0 },
      { t: 2600, v: 255, bend: 0.3 }
    ]);
  });
});

describe("the bank's order and its looks per kind", () => {
  const look = (id: string, kind: SavedLook["kind"]) =>
    saved(region("a", 0, 4000), { id, name: id, kind });
  const looks = [
    look("c1", "calm"),
    look("d1", "drop"),
    look("any", null),
    look("b1", "build"),
    look("d2", "drop")
  ];

  it("lists drops, builds, calm, then the rest; saved order inside each", () => {
    expect(orderedLooks(looks).map((l) => l.id)).toEqual(["d1", "d2", "b1", "c1", "any"]);
  });

  it("hands out a kind's looks in turn", () => {
    expect([0, 1, 2].map((i) => lookForKind(looks, "drop", i)?.id)).toEqual(["d1", "d2", "d1"]);
    expect(lookForKind(looks, "build", 5)?.id).toBe("b1");
  });

  it("has nothing for music without a kind, or a kind without looks", () => {
    expect(lookForKind(looks, null, 0)).toBeNull();
    expect(lookForKind([look("d1", "drop")], "calm", 0)).toBeNull();
  });

  it("validates what is stored", () => {
    expect(SavedLooksSchema.safeParse(looks).success).toBe(true);
    expect(SavedLooksSchema.safeParse([{ ...looks[0], name: "  " }]).success).toBe(false);
    expect(SavedLooksSchema.safeParse([{ ...looks[0], lengthMs: 0 }]).success).toBe(false);
  });
});

describe("effect bank in the editor", () => {
  it("puts a look on the selected regions; a linked copy stands for its original", () => {
    const regions = {
      a: region("a", 0, 4000),
      b: region("b", 4000, 8000, { parentId: "a" }),
      c: region("c", 8000, 12000)
    };
    expect(lookTargets(regions, ["b", "c", "a", "gone"]).map((r) => r.id)).toEqual(["a", "c"]);
    expect(lookTargets(regions, [])).toEqual([]);
  });

  it("changes the regions whose strip has the effect and counts the others", () => {
    const look = saved(region("a", 0, 4000));
    const result = applyLookTo(
      look,
      [
        region("x", 0, 4000),
        region("y", 4000, 8000, { deviceId: "old" }),
        region("z", 0, 1, { deviceId: "unknown" })
      ],
      {
        effects: new Map([
          ["d", NAMES],
          ["old", ["Solid"]]
        ]),
        palette: [BLUE, PINK],
        grid
      }
    );
    expect(result.changed.map((r) => [r.id, r.effect.fx])).toEqual([["x", 1]]);
    expect(result.missing).toBe(2);
  });

  it("uses the show's two colors when it has two, else the song's", () => {
    const twoColors = [region("a", 0, 1, { effect: effect({ col: [RED, BLACK, CYAN] }) })];
    const oneColor = [region("a", 0, 1, { effect: effect({ col: [RED, BLACK, BLACK] }) })];
    expect(bankPalette(twoColors, [BLUE, PINK])).toEqual([RED, CYAN]);
    // a draft: every region in the main color only
    expect(bankPalette(oneColor, [BLUE, PINK])).toEqual([BLUE, PINK]);
    expect(bankPalette([], [BLUE, PINK])).toEqual([BLUE, PINK]);
    expect(bankPalette([], null)).toBeNull();
  });

  it("dresses a draft: each phrase in a look for its music, the looks in turn", () => {
    const strobe = saved(region("a", 0, 4000), { id: "d1", effectName: "Fest Strobe" });
    const comet = saved(region("a", 0, 4000), { id: "d2", effectName: "Fest Comet" });
    const draft = [
      region("p1", 0, 4000),
      region("p2", 4000, 8000),
      region("p3", 8000, 12000),
      region("p4", 12000, 16000)
    ];
    const kinds: Record<string, SavedLook["kind"]> = {
      p1: "drop",
      p2: "calm",
      p3: "drop",
      p4: "drop"
    };
    const { regions, dressed } = dressFromBank(draft, [strobe, comet], (r) => kinds[r.id], {
      effects: new Map([["d", NAMES]]),
      palette: [BLUE, PINK],
      grid
    });
    expect(dressed).toBe(3);
    expect(regions.map((r) => r.effect.fx)).toEqual([1, 7, 2, 1]);
    // the calm phrase has no look: it stays as drafted
    expect(regions[1]).toBe(draft[1]);
    expect(regions[0].effect.col[0]).toEqual(BLUE);
  });

  it("names a new look so that no two looks share a name", () => {
    const looks = [
      saved(region("a", 0, 1), { name: "Strobe" }),
      saved(region("a", 0, 1), { name: "strobe 2" })
    ];
    expect(freeLookName([], "Strobe")).toBe("Strobe");
    expect(freeLookName(looks, "Strobe")).toBe("Strobe 3");
    expect(freeLookName(looks, "Comet")).toBe("Comet");
  });
});
