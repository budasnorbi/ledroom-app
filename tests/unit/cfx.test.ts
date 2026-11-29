import { CFX_DEAD_ZONE, withCfx } from "@backend/nest/features/led/cfx";
import { DEFAULT_WLED_EFFECT } from "@render/utils/wled-fxdata";
import { describe, expect, it } from "vitest";

const effect = {
  ...DEFAULT_WLED_EFFECT,
  bri: 200,
  col: [
    [255, 0, 0],
    [0, 0, 0],
    [0, 0, 255]
  ] as typeof DEFAULT_WLED_EFFECT.col
};

describe("withCfx (Color FX knob on the lights)", () => {
  it("leaves the effect alone around the center", () => {
    expect(withCfx(effect, 0)).toBe(effect);
    expect(withCfx(effect, CFX_DEAD_ZONE)).toBe(effect);
    expect(withCfx(effect, NaN)).toBe(effect);
  });

  it("fades to black turning left", () => {
    expect(withCfx(effect, -0.5).bri).toBe(100);
    expect(withCfx(effect, -1).bri).toBe(0);
    expect(withCfx(effect, -2).bri).toBe(0);
    expect(withCfx({ ...effect, bri: undefined }, -0.5).bri).toBe(128);
  });

  it("washes the colors to white turning right, brightness kept", () => {
    const half = withCfx(effect, 0.5);
    expect(half.col).toEqual([
      [255, 128, 128],
      [128, 128, 128],
      [128, 128, 255]
    ]);
    expect(half.bri).toBe(200);
    expect(
      withCfx(effect, 1)
        .col.flat()
        .every((v) => v === 255)
    ).toBe(true);
  });
});
