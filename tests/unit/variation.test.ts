import {
  onStrip,
  spreadVariations,
  swappedColors,
  uncorrected,
  withVariation
} from "@backend/nest/features/led/variation";
import { encodeStatePacket, StreamSegment } from "@backend/nest/features/led/wled.stream";
import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { describe, expect, it } from "vitest";

const segment: StreamSegment = {
  segId: 1,
  effect: {
    ...DEFAULT_WLED_EFFECT,
    col: [
      [255, 0, 0],
      [0, 0, 0],
      [0, 0, 255]
    ]
  },
  clock: { periodMs: 500, position: 3.25 }
};

describe("withVariation", () => {
  it("plays the show as it is without a variation", () => {
    expect(withVariation(segment, undefined)).toEqual({ ...segment, reverse: false });
  });

  it.each([
    ["one beat per cycle: the strips hit together", "Fest Bump", { period: 1 }, 0.25, 0],
    ["half beats too", "Fest Strobe", { period: 0.5 }, 0.5, 0],
    ["two beats per cycle: one beat apart", "Fest Bump", { period: 2 }, 0.25, 0.5],
    ["three strips over four beats", "Fest Hit Hold", { period: 4 }, 1 / 3, 0.25],
    ["a pulse from the middle", "Fest Pulse Wave", { period: 1 }, 0.25, 0],
    ["a moving look that flashes", "Fest Beams Sweep Flash Mix", { period: 1 }, 0.25, 0],
    ["an effect whose name isn't known", undefined, { period: 1 }, 0.25, 0],
    ["a chase runs around the booth", "Fest Step Chase", { period: 1 }, 0.25, 0.25],
    ["a calm look drifts on", "Fest Aurora", { period: 1 }, 0.25, 0.25],
    ["a cycle as long as its region", "Fest Ramp", { period: 7, periodFit: 1 }, 0.25, 0.25]
  ])("shifts a hit by whole beats only: %s", (_what, fxName, set, offset, shift) => {
    const hit = { ...segment, effect: { ...segment.effect!, clock: true, fxName, ...set } };
    const v = withVariation(hit, { mirror: false, offset, swapColors: false });
    expect(v.clock!.position).toBeCloseTo(3.25 + shift, 6);
  });

  it("mirrors, shifts the cycles and swaps main and accent", () => {
    const v = withVariation(segment, { mirror: true, offset: 0.5, swapColors: true });
    expect(v.reverse).toBe(true);
    expect(v.clock).toEqual({ periodMs: 500, position: 3.75 });
    expect(v.effect!.col).toEqual([
      [0, 0, 255],
      [0, 0, 0],
      [255, 0, 0]
    ]);
  });

  it("keeps the color of a look without an accent: swapped with black it would go dark", () => {
    const col = [
      [255, 255, 255],
      [0, 0, 0],
      [0, 0, 0]
    ] as NonNullable<StreamSegment["effect"]>["col"];
    const flash = { ...segment, effect: { ...segment.effect!, col } };
    const v = withVariation(flash, { mirror: true, offset: 0.5, swapColors: true });
    expect(v.effect!.col).toEqual(col);
  });

  it("swaps back without a jump when a curve fades the accent to black", () => {
    const main = (red: number) =>
      swappedColors([
        [0, 0, 255],
        [0, 0, 0],
        [red, 0, 0]
      ])[0];
    expect(main(255)).toEqual([255, 0, 0]);
    expect(main(0)).toEqual([0, 0, 255]);
    for (let red = 1; red <= 255; red++)
      main(red).forEach((c, i) => expect(Math.abs(c - main(red - 1)[i])).toBeLessThan(10));
  });

  it("leaves switched-off segments alone", () => {
    expect(withVariation({ segId: 2 }, { mirror: true, offset: 0.5, swapColors: true })).toEqual({
      segId: 2
    });
  });

  it("sends the reverse option to the strip (bit 3)", () => {
    const packet = encodeStatePacket(1, false, [
      withVariation(segment, { mirror: true, offset: 0, swapColors: false })
    ]);
    expect(packet[10 + 8] & 0x08).toBe(0x08);
    expect(encodeStatePacket(1, false, [segment])[10 + 8] & 0x08).toBe(0);
  });
});

describe("spreadVariations", () => {
  it("shifts strips evenly around the booth, every other one mirrored with swapped colors", () => {
    expect(spreadVariations(4)).toEqual([
      { mirror: false, offset: 0, swapColors: false },
      { mirror: true, offset: 0.25, swapColors: true },
      { mirror: false, offset: 0.5, swapColors: false },
      { mirror: true, offset: 0.75, swapColors: true }
    ]);
    expect(spreadVariations(1)).toEqual([{ mirror: false, offset: 0, swapColors: false }]);
  });
});

describe("a strip's color correction", () => {
  const purple = { ...segment, effect: { ...segment.effect!, col: [[150, 0, 255], [0, 0, 0], [255, 255, 255]] } } as StreamSegment; // prettier-ignore
  const variation = { mirror: false, offset: 0, swapColors: false, white: [255, 230, 180] as [number, number, number] }; // prettier-ignore
  const corrected = [[150, 0, 180], [0, 0, 0], [255, 230, 180]]; // prettier-ignore

  it("turns the strip's channels down, on its own and as part of the canvas", () => {
    const window = { from: 0, to: 40, total: 80 };
    expect(onStrip(purple, undefined, { flip: false }, variation).effect!.col).toEqual(corrected);
    expect(onStrip(purple, "flow", { flip: false, flow: window }, variation).effect!.col).toEqual(
      corrected
    );
  });

  it("leaves a darkening layer alone: the light under it is corrected already", () => {
    const dark = { ...purple, multiply: true };
    expect(onStrip(dark, undefined, { flip: false }, variation).effect).toEqual(dark.effect);
  });

  it("is taken back for the stage, which shows the colors as picked", () => {
    const sent = Uint8Array.from(corrected.flat());
    expect([...uncorrected(sent, variation.white)]).toEqual([150, 0, 255, 0, 0, 0, 255, 255, 255]);
  });
});

describe("onStrip", () => {
  const flow = { from: 40, to: 80, total: 120 };
  const variation = { mirror: true, offset: 0.5, swapColors: true };

  it("shows a spread region's window without the strip's variation, backwards over the canvas", () => {
    expect(onStrip(segment, "flow", { flow, flip: true }, variation)).toEqual({
      ...segment,
      reverse: undefined,
      window: flow
    });
    expect(
      onStrip({ ...segment, reverse: true }, "flow", { flow, flip: false }, undefined)
    ).toEqual({ ...segment, reverse: undefined, window: { from: 80, to: 40, total: 120 } });
  });

  it("plays the whole effect where it can't be spread, turned on a flipped strip", () => {
    const place = { flow, flip: true };
    expect(onStrip(segment, "step", place, undefined)).toEqual({ ...segment, reverse: true });
    expect(onStrip({ ...segment, clock: undefined }, "flow", place, undefined).window).toBe(
      undefined
    );
    // flipped and mirrored: forwards again
    expect(onStrip(segment, undefined, place, variation).reverse).toBe(false);
  });
});
