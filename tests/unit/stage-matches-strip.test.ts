import { effectAt, roundAutomation } from "@backend/nest/features/led/automation";
import type { Region, WledEffect } from "@backend/nest/features/led/led.types";
import { addPoint, anchored } from "@render/components/curve-lanes/curve-keys";
import { baseValue, formatValue } from "@render/components/curve-lanes/lane-params";
import { paletteLut, renderFest, type PaletteDef } from "@render/utils/fest-render";
import { DEFAULT_WLED_EFFECT } from "@render/utils/wled-fxdata";
import { describe, expect, it } from "vitest";

describe("period lane of a cycle longer than 32 beats", () => {
  it("a step added late in a 64 beat build leaves the build before it as it was", () => {
    const beatMs = 500;
    const lengthMs = 64 * beatMs;
    // the show generator's fill-up over a 16 bar build
    const effect: WledEffect = {
      ...DEFAULT_WLED_EFFECT,
      fxName: "Fest Fill Up",
      clock: true,
      period: 64,
      periodFit: 1
    };
    const region: Region = {
      id: "r",
      songId: "s",
      label: "Build",
      startMs: 0,
      endMs: lengthMs,
      effect
    };
    // AutomationLanes.partOf, then a double-click in the lane (RegionCurve), then update()
    const flat = anchored([{ t: 0, v: baseValue(region, "period"), bend: 0 }], lengthMs, true);
    const { period } = roundAutomation({ period: addPoint(flat, 48 * beatMs, 2) });
    expect(formatValue("period", period![0].v as number)).toBe("64 beats"); // the lane says
    expect(effectAt(effect, { period }, 0).period).toBe(64); // the strip and stage play
  });
});

describe("palettes as the firmware draws them", () => {
  const red: WledEffect["col"][0] = [255, 0, 0];
  const blue: WledEffect["col"][0] = [0, 0, 255];
  const black: WledEffect["col"][0] = [0, 0, 0];
  const draw = (pal: number, def: PaletteDef, col: WledEffect["col"]) => {
    const effect = { ...DEFAULT_WLED_EFFECT, pal, col, o1: true, ix: 0, c1: 0 };
    const palette = paletteLut(pal, def, col);
    const len = 160;
    const rgb = renderFest({
      name: "Fest Bump",
      effect,
      len,
      cycle: 0,
      frac: 0,
      palette,
      newCycle: true
    })!;
    return (led: number) => [...rgb.subarray(led * 3, led * 3 + 3)];
  };

  it("* Colors Only without a color 3 is half color 1, half color 2", () => {
    // json.cpp serves c1 x5, c2 x5, c3 x5, c1; Segment::loadPalette() drops a black color 3
    const def = [..."1111122222333331"].map((n) => `c${n}`);
    const at = draw(5, def, [red, blue, black]);
    expect(at(60)).toEqual(red);
    expect(at(120)).toEqual(blue);
  });

  it("Rainbow runs back to its first color over the last sixteenth", () => {
    // RainbowColors_gc22 (palettes.cpp) as /json/palx serves it; paletteAt() wraps entry 15 to 0
    const hex = [
      0xff0000, 0xeb7000, 0xd59b00, 0xd5ba00, 0xd5d500, 0x9ceb00, 0x00ff00, 0x00eb70, 0x00d59b,
      0x009cd4, 0x0000ff, 0x7000eb, 0x9b00d5, 0xba00bb, 0xd5009b, 0xeb0072
    ];
    const def = hex.map((c, i) => [i << 4, c >> 16, (c >> 8) & 255, c & 255]);
    const at = draw(11, def, [red, black, black]);
    // LED 157 of 160: 252/256, three quarters of the way from 0xeb0072 to 0xff0000
    expect(at(157)[2]).toBeLessThan(40);
  });
});
