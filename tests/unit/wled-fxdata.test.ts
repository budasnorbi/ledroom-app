import { describe, expect, it } from "vitest";
import { hexToRgb, rgbToHex, sortedEffects } from "@renderer/utils/wled-fxdata";

describe("sortedEffects", () => {
  const names = ["Solid", "Fade", "RSVD", "Twinklekeys", "Pop Corn", "Bpm"];
  // fxdata entry: sliders;colors;palette;flags;defaults
  const fxdata = [";,;!;1;", ";,;!;1;", ";,;!;1;", ";,;!;2;", ";,;!;v;", ";,;!;1;"];

  it("puts Solid first, then sorts by name", () => {
    const ids = sortedEffects(names, fxdata, false).map((e) => e.name);
    expect(ids).toEqual(["Solid", "Bpm", "Fade"]);
  });

  it("hides reserved and audio-reactive effects", () => {
    const names2 = ["Solid", "RSVD", "-", "Pop Corn"];
    const fx = [";,;!;1;", ";,;!;1;", ";,;!;1;", ";,;!;v;"];
    expect(sortedEffects(names2, fx, false).map((e) => e.name)).toEqual(["Solid"]);
  });

  it("shows 2D-only effects on a matrix with the ▦ marker", () => {
    const entries = sortedEffects(names, fxdata, true);
    const twinkle = entries.find((e) => e.name === "Twinklekeys");
    expect(twinkle?.label).toBe("Twinklekeys ▦");
    expect(entries.map((e) => e.name)).toContain("Twinklekeys");
  });

  it("keeps effects flagged for both 1D and 2D", () => {
    expect(sortedEffects(["Gradient"], [";12;"], false).map((e) => e.name)).toEqual(["Gradient"]);
  });
});

describe("color helpers", () => {
  it("round-trips rgb <-> hex", () => {
    expect(rgbToHex([255, 160, 0])).toBe("#ffa000");
    expect(hexToRgb("#ffa000")).toEqual([255, 160, 0]);
    expect(rgbToHex([0, 0, 0])).toBe("#000000");
  });
});
