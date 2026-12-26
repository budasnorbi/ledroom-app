import { dominantColors } from "@backend/nest/features/led/cover-colors";
import { describe, expect, it } from "vitest";

/** RGBA pixels: [count, r, g, b] runs. */
function image(...runs: [number, number, number, number][]): Uint8ClampedArray {
  const out: number[] = [];
  for (const [n, r, g, b] of runs) for (let i = 0; i < n; i++) out.push(r, g, b, 255);
  return new Uint8ClampedArray(out);
}

describe("dominantColors", () => {
  it("takes the strongest hue as main and the next distinct one as accent", () => {
    // mostly deep blue, some orange, a lot of black (ignored)
    const [main, accent] = dominantColors(
      image([600, 20, 40, 200], [300, 230, 120, 20], [1400, 0, 0, 0])
    )!;
    expect(main[2]).toBe(255); // blue
    expect(main[0]).toBeLessThan(80);
    expect(accent[0]).toBe(255); // orange
    expect(accent[2]).toBeLessThan(100);
  });

  it("derives an accent for a one-color cover", () => {
    const [main, accent] = dominantColors(image([1000, 200, 0, 40]))!;
    expect(main[0]).toBe(255);
    expect(accent).not.toEqual(main);
  });

  it("gives nothing for a grey or black-and-white cover", () => {
    expect(
      dominantColors(image([1000, 128, 128, 128], [1000, 255, 255, 255], [1000, 0, 0, 0]))
    ).toBeNull();
  });

  it("ignores browns and skin: a dull brown photo with a small neon sign gives the neon", () => {
    // mostly brown (wood, skin), a little vivid magenta
    const [main] = dominantColors(
      image([1500, 120, 75, 40], [500, 200, 150, 110], [150, 255, 0, 200])
    )!;
    expect(main[0]).toBe(255);
    expect(main[2]).toBeGreaterThan(150); // magenta, not orange
  });

  it("gives nothing for an all-brown cover", () => {
    expect(dominantColors(image([1000, 120, 75, 40], [1000, 90, 60, 30]))).toBeNull();
  });
});
