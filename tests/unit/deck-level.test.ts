import { deckLevel, STEM_UNITY } from "@backend/nest/features/led/deck-level";
import { describe, expect, it } from "vitest";

const level = (fader: number, low: number, mid: number, high: number, cfx = 0) =>
  deckLevel({ fader, low, mid, high, cfx });

describe("deckLevel", () => {
  it("is full with the fader up and the EQ centered", () => {
    expect(level(1, 0.5, 0.5, 0.5)).toBe(1);
  });

  it("follows the fader", () => {
    expect(level(0.25, 0.5, 0.5, 0.5)).toBe(0.25);
    expect(level(0, 0.5, 0.5, 0.5)).toBe(0);
  });

  it("dims by the sum of the EQ knobs", () => {
    expect(level(1, 0, 0.5, 0.5)).toBeCloseTo(2 / 3);
    expect(level(1, 0, 0, 0)).toBe(0);
    expect(level(0.5, 0, 0.5, 0.5)).toBeCloseTo(1 / 3);
  });

  it("lets a boost make up for a cut, never past full", () => {
    expect(level(1, 0, 1, 0.5)).toBe(1);
    expect(level(1, 1, 1, 1)).toBe(1);
  });

  it("dims to black with the CFX knob turned either way from its center", () => {
    for (const way of [-1, 1]) {
      expect(level(1, 0.5, 0.5, 0.5, way * 0.02)).toBe(1); // as good as centered
      expect(level(1, 0.5, 0.5, 0.5, way * 0.5)).toBe(0.5);
      expect(level(0.5, 0.5, 0.5, 0.5, way * 0.5)).toBe(0.25);
      expect(level(1, 0.5, 0.5, 0.5, way)).toBe(0);
    }
    expect(level(1, 0.5, 0.5, 0.5, NaN)).toBe(1);
  });

  it("dims by the sum of the stem levels, never past full", () => {
    const stems = (...of: number[]) =>
      deckLevel({ fader: 1, low: 0.5, mid: 0.5, high: 0.5, cfx: 0, stems: of });
    const [on, off] = [STEM_UNITY, 0];
    expect(stems(on, on, on, on)).toBe(1);
    expect(stems(on, on, on, off)).toBeCloseTo(0.75); // drums out
    expect(stems(on, off, off, off)).toBeCloseTo(0.25); // a cappella
    expect(stems(off, off, off, off)).toBe(0);
    expect(stems(1, 1, 1, 1)).toBe(1);
  });

  it("counts unknown knobs as centered and an unknown fader as up", () => {
    expect(level(NaN, NaN, NaN, NaN)).toBe(1);
    expect(level(1, NaN, 0, 0.5)).toBeCloseTo(2 / 3);
  });
});
