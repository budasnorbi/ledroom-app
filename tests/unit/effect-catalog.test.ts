import {
  EFFECTS,
  EffectDefSchema,
  effectDef,
  hiddenInPicker,
  isClockEffect,
  normalizeEffect,
  restartCycles
} from "@backend/nest/features/led/effect-catalog";
import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { describe, expect, it } from "vitest";

describe("effect catalog", () => {
  it("knows the hand-written effects and the looks, each once", () => {
    expect(EFFECTS.filter((e) => e.kind === "fest").length).toBe(60);
    expect(EFFECTS.filter((e) => e.kind === "beat").length).toBe(16);
    expect(EFFECTS.filter((e) => e.kind === "look").length).toBe(168);
    expect(new Set(EFFECTS.map((e) => e.name)).size).toBe(EFFECTS.length);
  });

  it("fits WLED's 255 effect slots with Solid and the 10 kept stock effects", () => {
    expect(1 + 10 + EFFECTS.length).toBeLessThanOrEqual(255);
  });

  it("leaves duplicates out of the picker, plain looks too", () => {
    expect(hiddenInPicker("Beat Strobe")).toBe(true);
    expect(hiddenInPicker("Fest Strobe")).toBe(false);
    const looks = EFFECTS.filter((e) => e.kind === "look");
    const hidden = looks.filter((e) => hiddenInPicker(e.name));
    expect(hidden.map((e) => e.name)).toContain("Fest Clouds");
    expect(hidden.length).toBeLessThan(looks.length / 4);
  });

  it("parses each entry's controls and defaults", () => {
    const gate = effectDef("Fest Gate")!;
    expect(gate.controls.sliders.map((s) => s.key)).toEqual(["sx", "ix", "c1", "c2", "c3"]);
    expect(gate.defaults).toEqual({ sx: 200, ix: 160, c1: 109, c2: 109, c3: 16 });
    expect(effectDef("Fest Shutter")!.startPeriod).toBe(1);
    expect(effectDef("Fest Strobe")!.startPeriod).toBe(1 / 4);
  });

  it("rejects entries that don't fit their controls", () => {
    const entry = {
      name: "Fest X",
      data: "Rate (no clock),Width;Fx;!;1;sx=200",
      direction: "mirror"
    };
    expect(EffectDefSchema.safeParse(entry).success).toBe(true);
    // a default for a slider the effect doesn't show
    expect(
      EffectDefSchema.safeParse({ ...entry, data: "Rate (no clock);Fx;!;1;c2=3" }).success
    ).toBe(false);
    // c3 is a 5-bit field
    expect(EffectDefSchema.safeParse({ ...entry, data: ",,,,Steps;Fx;!;1;c3=40" }).success).toBe(
      false
    );
    // a direction rule on an option the effect doesn't have
    expect(EffectDefSchema.safeParse({ ...entry, direction: { reverseWith: "o2" } }).success).toBe(
      false
    );
    expect(EffectDefSchema.safeParse({ ...entry, name: "Festival" }).success).toBe(false);
  });

  it("counts Note Build's restarts by its Steps slider", () => {
    const e = { ...DEFAULT_WLED_EFFECT, c3: 8 };
    expect(restartCycles({ ...e, fxName: "Fest Note Build" })).toBe(8);
    expect(restartCycles({ ...e, fxName: "Fest Strobe" })).toBe(1);
  });

  it("makes a region's effect fit its catalog entry", () => {
    const strobe = { ...DEFAULT_WLED_EFFECT, fxName: "Fest Strobe", c3: 200, o2: true, o1: true };
    const fixed = normalizeEffect(strobe);
    expect(fixed).toMatchObject({ clock: true, period: 1 / 4, c3: 31, o1: true, o2: false });
    // already consistent, or not a catalog effect: the same object
    expect(normalizeEffect(fixed)).toBe(fixed);
    const solid = { ...DEFAULT_WLED_EFFECT, fxName: "Solid", c3: 200 };
    expect(normalizeEffect(solid)).toBe(solid);
  });

  it("treats unknown names with the usermod's prefix as clock effects", () => {
    expect(isClockEffect("Fest Brand New")).toBe(true);
    expect(isClockEffect("Solid")).toBe(false);
  });
});
