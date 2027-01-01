import {
  DEFAULT_CLOCK_PERIOD,
  defaultClockPeriod,
  isClockEffect,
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
