import { withEffectName } from "@backend/nest/features/led/effect-names";
import type { WledEffect } from "@backend/nest/features/led/led.types";
import { DEFAULT_WLED_EFFECT } from "@render/utils/wled-fxdata";
import { describe, expect, it } from "vitest";

const effect = (fx: number, fxName?: string): WledEffect => ({
  ...DEFAULT_WLED_EFFECT,
  fx,
  fxName
});

describe("withEffectName", () => {
  it("learns the name of its number", () => {
    expect(withEffectName(effect(2), ["Solid", "Blink", "Fest Strobe"]).fxName).toBe("Fest Strobe");
  });
  it("doesn't take the name of an unused slot", () => {
    const e = effect(1);
    expect(withEffectName(e, ["Solid", "RSVD"])).toBe(e);
  });
  it("follows its name to a new number", () => {
    expect(withEffectName(effect(2, "Fest Strobe"), ["Solid", "Fest Strobe", "RSVD"]).fx).toBe(1);
  });
  it("stays as it is when its name is gone or already matches", () => {
    const gone = effect(2, "Fest Gone");
    expect(withEffectName(gone, ["Solid", "Blink", "Fest Strobe"])).toBe(gone);
    const same = effect(1, "Blink");
    expect(withEffectName(same, ["Solid", "Blink"])).toBe(same);
  });
});
