import { deckLevel } from "@backend/nest/features/led/deck-level";
import { describe, expect, it } from "vitest";

const level = (fader: number, low: number, mid: number, high: number) =>
  deckLevel({ fader, low, mid, high });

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

  it("counts unknown knobs as centered and an unknown fader as up", () => {
    expect(level(NaN, NaN, NaN, NaN)).toBe(1);
    expect(level(1, NaN, 0, 0.5)).toBeCloseTo(2 / 3);
  });
});
