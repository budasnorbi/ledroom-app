import type { Rgb } from "@backend/nest/features/led/led.types";
import {
  cleanHue,
  cleanPair,
  goodPair,
  hsvToRgb,
  hueGap,
  hueOf,
  LED_HUES,
  MIN_PAIR_GAP_DEG
} from "@backend/nest/features/led/song-palette";
import { describe, expect, it } from "vitest";

const hue = (c: Rgb) => Math.round(hueOf(c).h);

describe("cleanHue", () => {
  it("snaps muddy in-between hues to clean LED ones", () => {
    expect(cleanHue(80)).toBe(50); // chartreuse → gold
    expect(cleanHue(100)).toBe(120); // lime → green
    expect(cleanHue(350)).toBe(0);
    for (let h = 0; h < 360; h += 7) expect(LED_HUES).toContain(cleanHue(h));
  });
});

describe("goodPair", () => {
  it("wants the colors apart and not red with green", () => {
    expect(goodPair(200, 220)).toBe(false);
    expect(goodPair(0, 120)).toBe(false);
    expect(goodPair(120, 0)).toBe(false);
    expect(goodPair(225, 35)).toBe(true);
  });
});

describe("cleanPair", () => {
  const seeds = Array.from({ length: 50 }, (_, i) => (i + 0.5) / 50);

  it("keeps a good pair's hues and makes the main color full", () => {
    const [main, accent] = cleanPair([hsvToRgb(225, 0.6, 0.7), hsvToRgb(35, 1, 1)], 0.9);
    expect(main).toEqual(hsvToRgb(225, 1, 1));
    expect(hue(accent)).toBe(35);
  });

  it("always ends with a good pair of clean hues", () => {
    const bad: [Rgb, Rgb][] = [
      [hsvToRgb(0, 1, 1), hsvToRgb(120, 1, 1)], // red / green
      [hsvToRgb(200, 1, 1), hsvToRgb(215, 1, 1)], // too alike
      [hsvToRgb(80, 0.5, 0.5), hsvToRgb(85, 0.5, 0.5)] // muddy
    ];
    for (const pair of bad)
      for (const seed of seeds) {
        const [main, accent] = cleanPair(pair, seed);
        expect(LED_HUES).toContain(hue(main));
        expect(LED_HUES).toContain(hue(accent));
        expect(goodPair(hue(main), hue(accent)), `${pair} ${seed}`).toBe(true);
        expect(hueGap(hue(main), hue(accent))).toBeGreaterThanOrEqual(MIN_PAIR_GAP_DEG);
      }
  });

  it("varies the derived accent and its paleness between songs", () => {
    const accents = new Set(
      seeds.map((seed) => cleanPair([hsvToRgb(225, 1, 1), hsvToRgb(225, 1, 1)], seed)[1].join())
    );
    expect(accents.size).toBeGreaterThanOrEqual(4);
  });

  it("keeps a white accent", () => {
    expect(cleanPair([hsvToRgb(200, 1, 1), [255, 255, 255]], 0.5)[1]).toEqual([255, 255, 255]);
  });
});
