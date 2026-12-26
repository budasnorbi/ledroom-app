import { alignToBars, effectAt, regionClockAt } from "@backend/nest/features/led/automation";
import { applyLook, lookFromRegion } from "@backend/nest/features/led/look-library";
import { resolveRegions } from "@backend/nest/features/led/region-links";
import type { Automation, Region, WledEffect } from "@backend/nest/features/led/led.types";
import { steadyTempo } from "@backend/nest/features/led/tempo";
import { splitRegion } from "@render/utils/region-split";
import { expect, it } from "vitest";

const tempo = steadyTempo(500);
const grid = {
  bpm: 120,
  tempo,
  beatTimesMs: Array.from({ length: 80 }, (_, i) => i * 500),
  firstBarMs: 0
};
const region = (effect: Partial<WledEffect>, automation?: Automation): Region => ({
  id: "a",
  songId: "s",
  label: "a",
  startMs: 1500,
  endMs: 9500,
  effect: {
    fx: 1,
    fxName: "Fest Bump",
    clock: true,
    period: 3,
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
      [0, 0, 0]
    ],
    ...effect
  },
  automation
});

/** Both halves show what the whole did, as stored and read again. */
const sameLight = (whole: Region, atMs: number) => {
  const halves = resolveRegions(splitRegion(whole, atMs, tempo, "b"), grid).regions;
  expect(halves.map((r) => [r.id, r.startMs, r.endMs])).toEqual([
    ["a", whole.startMs, atMs],
    ["b", atMs, whole.endMs]
  ]);
  for (let ms = whole.startMs; ms < whole.endMs; ms += 37) {
    const half = halves[ms < atMs ? 0 : 1];
    const was = regionClockAt(whole, tempo, ms - whole.startMs);
    const now = regionClockAt(half, tempo, ms - half.startMs);
    expect(now.position).toBeCloseTo(was.position, 1);
    expect(now.periodMs).toBeCloseTo(was.periodMs, 0);
    const before = effectAt(whole.effect, whole.automation, ms - whole.startMs);
    const after = effectAt(half.effect, half.automation, ms - half.startMs);
    // a bent curve cut in two is the same within a few of 255 steps
    expect(Math.abs((after.bri ?? 255) - (before.bri ?? 255))).toBeLessThan(10);
    expect(after.c3).toBe(before.c3);
  }
};

it("the second half goes on in the cycle the first one stops in", () => {
  sameLight(region({}), 4000);
  sameLight(region({ phase: 0 }), 4000);
});

it("a period fitted to the region keeps its length in both halves", () => {
  sameLight(region({ period: 16, periodFit: 1 }), 4000);
  // its phase isn't the bars' one: reading the show again must not line it up with them
  sameLight(region({ period: 16, periodFit: 1, phase: 0 }), 4000);
});

it("curves are cut where the region is: bent ones, steps, speed and direction", () => {
  for (const bend of [0, 0.5, 1, -0.5, -1])
    for (const atMs of [2500, 5500, 7123, 9000])
      sameLight(
        region(
          {},
          {
            bri: [
              { t: 0, v: 0, bend },
              { t: 6000, v: 255, bend: -bend },
              { t: 8000, v: 20, bend: 0 }
            ],
            c3: [
              { t: 0, v: 2, bend: 0 },
              { t: 4000, v: 9, bend: 0 }
            ],
            period: [
              { t: 0, v: 2, bend: 0 },
              { t: 3000, v: 0, bend: 0 }
            ],
            dir: [
              { t: 0, v: 1, bend: 0 },
              { t: 8000, v: 0.2, bend: 0 }
            ]
          }
        ),
        atMs
      );
});

it("a cut on a curve point keeps the bends of the segments around it", () => {
  const curve = [
    { t: 0, v: 0, bend: 0.8 },
    { t: 4000, v: 255, bend: -0.4 },
    { t: 8000, v: 20, bend: 0 }
  ];
  const [left, right] = splitRegion(region({}, { bri: curve }), 5500, tempo, "b");
  expect(left.automation!.bri).toEqual(curve.slice(0, 2));
  expect(right.automation!.bri).toEqual(curve.slice(1).map((k) => ({ ...k, t: k.t - 4000 })));
});

it("a look saved from the second half still follows the bars of the song it is put on", () => {
  const [, right] = splitRegion(region({ phase: 0.5, period: 4 }), 4000, tempo, "b");
  const meta = { id: "l", name: "l", kind: null, effectName: "Fest Bump" };
  const target = { effects: ["Solid", "Fest Bump"], palette: null, grid };
  // starts on the third beat of a bar
  const put = applyLook(lookFromRegion(right, meta, null), region({}), target)!;
  expect(put.effect.phase).toBe(0.75);
  expect(put.effect.startCycle).toBeUndefined();
});

it("halves of a region with a fitted period follow the bars again once they get another speed", () => {
  const halves = splitRegion(region({ period: 16, periodFit: 1, phase: 0 }), 4000, tempo, "b");
  for (const { effect } of halves) {
    // as the editor sets it, on a region from the third beat of a bar
    const faster = { ...effect, period: 4, startCycle: undefined };
    expect(alignToBars(faster, 1000, grid.beatTimesMs, 0).phase).toBe(0.5);
  }
});
