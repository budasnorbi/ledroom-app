import { EFFECTS } from "@backend/nest/features/led/effect-catalog";
import type { WledEffect } from "@backend/nest/features/led/led.types";
import { renderFest } from "@render/utils/fest-render";
import { storyAt } from "@render/utils/fest-stories";
import { DEFAULT_WLED_EFFECT } from "@render/utils/wled-fxdata";
import { describe, expect, it } from "vitest";

const LEN = 60;
const STORIES = EFFECTS.filter((e) => storyAt(e.name, DEFAULT_WLED_EFFECT, LEN, 0, 0));
const col: WledEffect["col"] = [
  [255, 0, 0],
  [0, 0, 0],
  [0, 0, 255]
];
const frame = (name: string, over: Partial<WledEffect>, cycle: number, frac: number, len = LEN) =>
  renderFest({
    name,
    effect: { ...DEFAULT_WLED_EFFECT, col, ...over },
    len,
    cycle,
    frac,
    palette: null,
    newCycle: false
  })!;
const light = (rgb: Uint8Array) => {
  let sum = 0;
  for (let i = 0; i < rgb.length; i += 3) sum += Math.max(rgb[i], rgb[i + 1], rgb[i + 2]);
  return sum / (rgb.length / 3) / 255;
};

describe("story effects", () => {
  it("are all in the catalog", () => {
    expect(STORIES.length).toBe(15);
  });

  it.each(STORIES.map((e) => [e.name, e] as const))("%s is lit at every slider setting", (name) => {
    for (const v of [0, 128, 255])
      for (const len of [2, 7, 300]) {
        const story = storyAt(name, { ...DEFAULT_WLED_EFFECT, ix: v, c1: v, c2: v }, len, 1, 0.1)!;
        for (let i = 0; i < len; i++)
          story((i + 0.5) / len).forEach((l) => expect(l).toBeGreaterThanOrEqual(0));
      }
    const lit = Array.from({ length: 32 }, (_, k) => light(frame(name, {}, k >> 3, (k % 8) / 8)));
    expect(Math.max(...lit)).toBeGreaterThan(0.1);
  });

  it.each(["Crash", "Echo", "Firework", "Supernova", "Storm", "Big Bang", "Rope", "Vortex"])(
    "%s is brightest on the beat",
    (short) => {
      const { defaults } = EFFECTS.find((e) => e.name === `Fest ${short}`)!;
      const at = Array.from({ length: 16 }, (_, k) =>
        [0, 1, 2, 3].reduce(
          (s, c) => s + light(frame(`Fest ${short}`, defaults as object, c, k / 16)),
          0
        )
      );
      expect(at.indexOf(Math.max(...at)) / 16).toBeLessThanOrEqual(1 / 12);
    }
  );

  it("tells the same story before cycle 0 as after it", () => {
    // every story comes round after 64 cycles at the latest
    for (const { name } of STORIES)
      expect([...frame(name, {}, -3, 0.4)]).toEqual([...frame(name, {}, 61, 0.4)]);
  });

  it("Magnet opens from dots to a full strip with its Pull", () => {
    const at = [0, 128, 255].map((ix) => light(frame("Fest Magnet", { ix }, 0, 0.5)));
    expect(at[0]).toBeLessThan(0.35);
    expect(at[1]).toBeGreaterThan(at[0]);
    expect(at[2]).toBeGreaterThan(0.95);
  });
});
