import {
  alignToBars,
  barPhase,
  bendShape,
  cyclePosition,
  effectAt,
  fitAutomation,
  fitPeriod,
  laneValue,
  regionClockAt,
  roundAutomation
} from "@backend/nest/features/led/automation";
import { directionMode } from "@backend/nest/features/led/effect-catalog";
import type { Keyframe, WledEffect } from "@backend/nest/features/led/led.types";
import { describe, expect, it } from "vitest";

const effect = (over: Partial<WledEffect> = {}): WledEffect => ({
  fx: 0,
  sx: 128,
  ix: 128,
  c1: 0,
  c2: 0,
  c3: 0,
  o1: false,
  o2: false,
  o3: false,
  pal: 0,
  col: [
    [255, 0, 0],
    [0, 0, 0],
    [0, 0, 255]
  ],
  ...over
});

const key = (t: number, v: Keyframe["v"], bend = 0): Keyframe => ({ t, v, bend });

describe("bendShape", () => {
  it("is linear without bend", () => {
    expect(bendShape(0.25, 0)).toBeCloseTo(0.25);
  });
  it("starts slow with a positive bend and fast with a negative one", () => {
    expect(bendShape(0.5, 1)).toBeLessThan(0.5);
    expect(bendShape(0.5, -1)).toBeGreaterThan(0.5);
  });
  it("keeps the ends fixed", () => {
    for (const bend of [-1, -0.3, 0, 0.6, 1]) {
      expect(bendShape(0, bend)).toBeCloseTo(0);
      expect(bendShape(1, bend)).toBeCloseTo(1);
    }
  });
});

describe("laneValue", () => {
  const keys = [key(0, 0), key(1000, 100)];
  it("is undefined for an empty lane", () => {
    expect(laneValue([], 10)).toBeUndefined();
    expect(laneValue(undefined, 10)).toBeUndefined();
  });
  it("holds the first and last value outside the points", () => {
    expect(laneValue(keys, -50)).toBe(0);
    expect(laneValue(keys, 5000)).toBe(100);
  });
  it("starts with the later of two points on the region's start", () => {
    const keys = [
      { t: 0, v: 255, bend: 0 },
      { t: 0, v: 0, bend: 0 },
      { t: 1000, v: 100, bend: 0 }
    ];
    expect(laneValue(keys, 0)).toBe(0);
    expect(laneValue(keys, 0, true)).toBe(0);
    expect(laneValue(keys.slice(0, 2), 0)).toBe(0);
  });
  it("interpolates between points", () => {
    expect(laneValue(keys, 500)).toBeCloseTo(50);
  });
  it("interpolates colors per channel, rounded", () => {
    const colors = [key(0, [0, 0, 0]), key(100, [255, 100, 11])];
    expect(laneValue(colors, 50)).toEqual([128, 50, 6]);
  });
});

describe("effectAt", () => {
  it("returns the effect itself without automation", () => {
    const e = effect();
    expect(effectAt(e, undefined, 100)).toBe(e);
  });
  it("applies numeric lanes clamped to their range", () => {
    const e = effectAt(effect(), { sx: [key(0, 300)], c3: [key(0, 50)] }, 0);
    expect(e.sx).toBe(255);
    expect(e.c3).toBe(31);
  });
  it("turns the period lane (log2 beats) into beats", () => {
    expect(effectAt(effect(), { period: [key(0, -2)] }, 0).period).toBeCloseTo(0.25);
    expect(effectAt(effect(), { period: [key(0, 3)] }, 0).period).toBeCloseTo(8);
  });
  it("replaces automated colors only", () => {
    const e = effectAt(effect(), { col1: [key(0, [1, 2, 3])] }, 0);
    expect(e.col).toEqual([
      [255, 0, 0],
      [1, 2, 3],
      [0, 0, 255]
    ]);
  });
});

describe("cyclePosition", () => {
  const beatMs = 500; // 120 BPM
  it("counts cycles of a constant period", () => {
    // 1 beat per cycle: 1500 ms = 3 cycles
    expect(cyclePosition(effect({ period: 1 }), undefined, beatMs, 1500)).toBeCloseTo(3);
  });
  it("matches the constant period when the lane holds the same value", () => {
    const lane = { period: [key(0, 0), key(4000, 0)] }; // log2(1 beat)
    expect(cyclePosition(effect({ period: 1 }), lane, beatMs, 2000)).toBeCloseTo(4, 1);
  });
  it("integrates a period change instead of jumping", () => {
    // 1 beat for 1000 ms (2 cycles), then 1/2 beat for 1000 ms (4 cycles)
    const lane = { period: [key(0, 0), key(1000, 0), key(1001, -1), key(3000, -1)] };
    expect(cyclePosition(effect({ period: 1 }), lane, beatMs, 2000)).toBeCloseTo(6, 0);
  });
  it("keeps running forward where the direction curve is negative (it mirrors instead)", () => {
    // forward for 1000 ms (2 cycles), then 1000 ms more at the same speed
    const dir = [key(0, 1), key(1000, 1), key(1000.001, -1), key(2000, -1)];
    expect(cyclePosition(effect({ period: 1 }), { dir }, beatMs, 1000)).toBeCloseTo(2, 3);
    expect(cyclePosition(effect({ period: 1 }), { dir }, beatMs, 2000)).toBeCloseTo(4, 2);
  });
  it("doesn't jump at a hard step of the direction curve", () => {
    const dir = [key(0, 0.25), key(8000, 0.25), key(8000, 1), key(16000, 1)];
    expect(cyclePosition(effect({ period: 4 }), { dir }, beatMs, 7999)).toBeCloseTo(1, 2);
    expect(cyclePosition(effect({ period: 4 }), { dir }, beatMs, 8000)).toBeCloseTo(1, 4);
    expect(cyclePosition(effect({ period: 4 }), { dir }, beatMs, 10000)).toBeCloseTo(2, 4);
  });
  it("integrates a gliding direction (slows down to a stop, speeds up again)", () => {
    // 1 -> -1 linearly over 2000 ms: the speed is |direction|
    const dir = [key(0, 1), key(2000, -1)];
    expect(cyclePosition(effect({ period: 1 }), { dir }, beatMs, 1000)).toBeCloseTo(1, 3);
    expect(cyclePosition(effect({ period: 1 }), { dir }, beatMs, 2000)).toBeCloseTo(2, 1);
  });
});

describe("regionClockAt", () => {
  const beatMs = 500;
  const region = (over: Partial<Parameters<typeof regionClockAt>[0]> = {}) => ({
    startMs: 10000,
    effect: effect({ period: 1, clock: true }),
    ...over
  });
  it("mirrors the strip while the direction is backwards, the clock running forward", () => {
    const c = regionClockAt(region({ automation: { dir: [key(0, -0.5)] } }), beatMs, 500);
    expect(c.periodMs).toBeCloseTo(1000);
    expect(c.hold).toBe(false);
    expect(c.mirrored).toBe(true);
  });
  it("flips the mirror only where the effect starts over, never mid-pattern", () => {
    // 1 beat cycles; the direction turns at 750 ms (1.5 cycles in)
    const dir = [key(0, 1), key(750, 1), key(750.001, -1), key(4000, -1)];
    const at = (t: number) => regionClockAt(region({ automation: { dir } }), beatMs, t);
    expect(at(900).mirrored).toBe(false); // still cycle 1: the turn waits
    expect(at(1100).mirrored).toBe(true); // cycle 2 starts mirrored
    // a gliding turn stops 1.5 cycles in: through the stop the side never flickers,
    // it flips where cycle 2 starts (about 2366 ms)
    const glide = [key(0, 1), key(3000, -1)];
    const side = (t: number) =>
      regionClockAt(region({ automation: { dir: glide } }), beatMs, t).mirrored;
    expect([1300, 1450, 1500, 1550, 1700, 2300].map(side)).toEqual([
      false,
      false,
      false,
      false,
      false,
      false
    ]);
    expect(side(2450)).toBe(true);
  });
  it("plays a reversing effect backwards instead of mirroring it", () => {
    // Shutter closes from both ends to the middle: a mirror changes nothing, so it opens
    const shutter = effect({ period: 1, clock: true, fxName: "Fest Shutter" });
    const dir = [key(0, 1), key(1000, 1), key(1000.001, -1), key(2000, -1)];
    const c = regionClockAt(region({ effect: shutter, automation: { dir } }), beatMs, 1500);
    expect(c.periodMs).toBeCloseTo(-500);
    expect(c.mirrored).toBeUndefined();
    expect(c.position).toBeCloseTo(1, 2); // 2 cycles forward, 1 back
  });
  it("picks the direction mode by effect and its options", () => {
    const e = effect();
    expect(directionMode("Fest Comet", e)).toBe("mirror");
    expect(directionMode("Fest Comet", { ...e, o2: true })).toBe("reverse"); // two comets meet in the middle
    expect(directionMode("Fest Pulse Wave", e)).toBe("reverse"); // from the middle
    expect(directionMode("Fest Pulse Wave", { ...e, o2: true })).toBe("mirror"); // from the end
    expect(directionMode("Fest Beams Sweep In Gate", e)).toBe("reverse");
    expect(directionMode("Fest Beams Sweep", e)).toBe("mirror");
    expect(directionMode("Fest Clouds Hue", e)).toBe("reverse");
    expect(directionMode(undefined, e)).toBe("mirror");
  });
  it("flips a Note Build only at the start of a phrase (Steps notes)", () => {
    const build = effect({ period: 1, clock: true, fxName: "Fest Note Build", c3: 4 });
    const dir = [key(0, 1), key(750, 1), key(750.001, -1), key(8000, -1)];
    const at = (t: number) =>
      regionClockAt(region({ effect: build, automation: { dir } }), beatMs, t);
    expect(at(1900).mirrored).toBe(false); // cycle 3: the phrase from the start still builds
    expect(at(2100).mirrored).toBe(true); // cycle 4: the next phrase builds from the other end
  });
  it("holds still where the direction is 0", () => {
    expect(regionClockAt(region({ automation: { dir: [key(0, 0)] } }), beatMs, 500).hold).toBe(
      true
    );
  });
});

describe("fitPeriod", () => {
  it("fits the period to a share of the region", () => {
    // 6 s at 120 BPM = 12 beats; a third of it = 4 beats
    expect(fitPeriod(effect({ period: 1, periodFit: 3 }), 6000, 120).period).toBeCloseTo(4);
    expect(fitPeriod(effect({ period: 1, periodFit: 1 }), 6000, 120).period).toBeCloseTo(12);
  });
  it("leaves effects without a fit, or without a BPM, unchanged", () => {
    const e = effect({ period: 2 });
    expect(fitPeriod(e, 6000, 120)).toBe(e);
    expect(fitPeriod(effect({ period: 2, periodFit: 2 }), 6000, null).period).toBe(2);
  });
});

describe("fitAutomation", () => {
  it("leaves the curves alone when a move changes the length by a rounding error", () => {
    const curves = {
      sx: [
        { t: 0, v: 1, bend: 0 },
        { t: 900, v: 5, bend: 0 }
      ]
    };
    const moved = { startMs: 0.1 + 0.2, endMs: 1000.3 };
    expect(fitAutomation(curves, { startMs: 0, endMs: 1000 }, moved)).toBe(curves);
  });

  const span = (startMs: number, endMs: number) => ({ startMs, endMs });
  const ramp = [key(0, 0), key(400, 100), key(1000, 50)];

  it("extends a grown end with a flat line to a new end point", () => {
    const grown = fitAutomation({ sx: ramp }, span(0, 1000), span(0, 2000));
    expect(grown.sx).toEqual([key(0, 0), key(400, 100), key(1000, 50), key(2000, 50)]);
  });

  it("ends a shrunk end at the curve's value there", () => {
    const cut = fitAutomation({ sx: ramp }, span(0, 1000), span(0, 700));
    expect(cut.sx).toEqual([key(0, 0), key(400, 100), key(700, 75)]);
    const none = fitAutomation({ sx: ramp }, span(0, 1000), span(0, 200));
    expect(none.sx).toEqual([key(0, 0), key(200, 50)]);
  });

  it("keeps a fade on a copy a float's width shorter than its original", () => {
    // song 265787543: original 234.50000000000364 ms, copy 234.49999999999636 ms
    const fade = [key(0, 255), key(234.50000000000364, 0)];
    const fit = fitAutomation(
      { bri: fade },
      span(0, 234.50000000000364),
      span(0, 234.49999999999636)
    );
    expect(fit.bri!.at(-1)!.v).toBeCloseTo(0, 6);
  });

  it("keeps the points on the song when the start moves", () => {
    const grown = fitAutomation({ sx: ramp }, span(1000, 2000), span(500, 2000));
    expect(grown.sx!.map((k) => [k.t, k.v])).toEqual([
      [0, 0],
      [500, 0],
      [900, 100],
      [1500, 50]
    ]);
    const cut = fitAutomation({ sx: ramp }, span(1000, 2000), span(1200, 2000));
    expect(cut.sx!.map((k) => [k.t, k.v])).toEqual([
      [0, 50],
      [200, 100],
      [800, 50]
    ]);
  });

  it("leaves the curves of a moved region alone", () => {
    const auto = { sx: ramp };
    expect(fitAutomation(auto, span(0, 1000), span(3000, 4000))).toBe(auto);
  });

  it("leaves the steps of a staircase where they are on the song, on the beat or not", () => {
    const steps = [key(0, 4), key(6000, 8), key(6250, 12), key(6500, 16), key(6750, 20)];
    const grown = fitAutomation({ c3: steps }, span(0, 8000), span(0, 10000));
    expect(grown.c3!.map((k) => k.t)).toEqual([0, 6000, 6250, 6500, 6750]);
    const earlier = fitAutomation({ c3: steps }, span(1000, 9000), span(900, 9000));
    expect(earlier.c3!.map((k) => k.t + 900)).toEqual([900, 1000, 7000, 7250, 7500, 7750]);
  });

  it("keeps speed steps, without an end step", () => {
    // 16 beats of 500 ms, steps at 8, 12, 14 beats; grown to 20 beats
    const steps = [key(0, 0), key(4000, -1), key(6000, -2), key(7000, -3)];
    const grown = fitAutomation({ period: steps }, span(0, 8000), span(0, 10000), 500);
    expect(grown.period!.map((k) => k.t)).toEqual([0, 4000, 6000, 7000]);
    // cut to 13 beats: the steps after it go, the held value stays
    const cut = fitAutomation({ period: steps }, span(0, 8000), span(0, 6500), 500);
    expect(cut.period!.map((k) => [k.t, k.v])).toEqual([
      [0, 0],
      [4000, -1],
      [6000, -2]
    ]);
  });
});

describe("bar phase", () => {
  it("starts a region's cycles where the bars' cycles are", () => {
    expect(barPhase(5, 4)).toBeCloseTo(0.25);
    expect(barPhase(8, 4)).toBe(0);
    expect(barPhase(3, 1 / 2)).toBe(0);
  });

  it("adds the phase to the cycle position", () => {
    expect(cyclePosition(effect({ period: 4, phase: 0.25 }), undefined, 500, 1000)).toBeCloseTo(
      0.75
    );
  });

  it("aligns phased effects to the bars, leaves others alone", () => {
    const beats = Array.from({ length: 16 }, (_, i) => i * 500);
    const phased = effect({ period: 4, phase: 0 });
    expect(alignToBars(phased, 1500, beats, 0).phase).toBeCloseTo(0.75);
    expect(alignToBars(effect({ period: 4 }), 1500, beats, 0).phase).toBeUndefined();
  });
});

describe("period staircase", () => {
  const keys: Keyframe[] = [
    { t: 0, v: 0, bend: 0.5 },
    { t: 4000, v: -1, bend: 0 }
  ];
  it("holds each period until the next point, bends ignored", () => {
    expect(effectAt(effect({ period: 1 }), { period: keys }, 3999).period).toBe(1);
    expect(effectAt(effect({ period: 1 }), { period: keys }, 4000).period).toBe(0.5);
  });
  it("counts whole cycles per step", () => {
    // 500 ms beats: 8 cycles of 1 beat, then 2 cycles of 1/2 beat in 500 ms
    expect(cyclePosition(effect({ period: 1 }), { period: keys }, 500, 4500)).toBeCloseTo(10);
  });
});

describe("roundAutomation", () => {
  it("stores whole values: the direction in 1 % steps, colors in whole channels", () => {
    expect(
      roundAutomation({
        bri: [{ t: 0, v: 152.0000013, bend: 0 }],
        ix: [{ t: 500, v: 119.4999, bend: 0.5 }],
        dir: [{ t: 0, v: -0.3333, bend: 0 }],
        col0: [{ t: 0, v: [10.4, 200.6, 0], bend: 0 }]
      })
    ).toEqual({
      bri: [{ t: 0, v: 152, bend: 0 }],
      ix: [{ t: 500, v: 119, bend: 0.5 }],
      dir: [{ t: 0, v: -0.33, bend: 0 }],
      col0: [{ t: 0, v: [10, 201, 0], bend: 0 }]
    });
  });
});
