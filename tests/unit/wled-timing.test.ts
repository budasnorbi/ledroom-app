import {
  DEFAULT_CLOCK_PERIOD,
  defaultClockPeriod,
  isClockEffect,
  PERIOD_SHAPES,
  periodText
} from "@render/utils/wled-timing";
import { describe, expect, it } from "vitest";

describe("isClockEffect", () => {
  it("knows the Fest and Beat effects", () => {
    expect(isClockEffect("Fest Strobe")).toBe(true);
    expect(isClockEffect("Beat Rainbow")).toBe(true);
  });
  it("rejects stock effects and missing names", () => {
    expect(isClockEffect("Solid")).toBe(false);
    expect(isClockEffect("Festival")).toBe(false);
    expect(isClockEffect(undefined)).toBe(false);
  });
});

describe("periodText", () => {
  it("names straight lengths", () => {
    expect(periodText(4)).toBe("1 bar");
    expect(periodText(1 / 16)).toBe("1/16 beat");
  });
  it("gives other lengths in beats", () => {
    expect(periodText(12)).toBe("12 beats");
    expect(periodText(1.37)).toBe("1.37 beats");
  });
});

describe("defaultClockPeriod", () => {
  it("has longer starting periods for slow effects", () => {
    expect(defaultClockPeriod("Fest Ramp")).toBe(8);
    expect(defaultClockPeriod("Beat Breathe")).toBe(4);
  });
  it("falls back to the default period", () => {
    expect(defaultClockPeriod("Fest Strobe")).toBe(DEFAULT_CLOCK_PERIOD);
    expect(defaultClockPeriod(undefined)).toBe(DEFAULT_CLOCK_PERIOD);
  });
});

describe("PERIOD_SHAPES", () => {
  it("rises like a snare roll: halving steps of doubling speed", () => {
    const riser = PERIOD_SHAPES.find((s) => s.id === "riser")!.points(0);
    expect(riser.map((p) => p.v)).toEqual([0, -1, -2, -3, -4]);
    expect(riser.map((p) => p.at)).toEqual([0, 0.5, 0.75, 0.875, 0.9375]);
    expect(PERIOD_SHAPES.every((s) => s.points(0).every((p) => p.bend === 0))).toBe(true);
  });
});
