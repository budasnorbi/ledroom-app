import { describe, expect, it } from "vitest";
import type { Keyframe } from "@backend/nest/features/led/led.types";
import { anchored } from "@renderer/components/curve-lanes/curve-keys";
import { findPattern } from "@renderer/components/curve-lanes/curve-pattern";

const key = (t: number, v: number, bend = 0): Keyframe => ({ t, v, bend });

describe("findPattern", () => {
  it("ends with points dragged together on the region's start", () => {
    const keys = [key(0, 0), key(0, 100), key(0, 0), key(1000, 50), key(4000, 50)];
    let reads = 0;
    const counted = new Proxy(keys, {
      get: (target, prop) => {
        if (++reads > 100_000) throw new Error("does not end");
        return Reflect.get(target, prop);
      }
    });
    expect(findPattern(counted, 4000)).toBeNull();
  });

  it("repeats a staircase drawn twice to the region's end, over the rest", () => {
    // 1/4, 1/2 beat steps every 500 ms, twice, then a held 1 beat to the end (4000 ms)
    const keys = anchored(
      [key(0, -2), key(250, -1), key(500, -2), key(750, -1), key(1000, 0)],
      4000,
      true
    );
    const p = findPattern(keys, 4000, true)!;
    expect(p.periodMs).toBe(500);
    expect(p.endMs).toBe(1000);
    expect(p.filled.map((k) => [k.t, k.v])).toEqual([
      ...Array.from({ length: 16 }, (_, i) => [i * 250, i % 2 ? -1 : -2]),
      [4000, -1]
    ]);
  });

  it("repeats a ramp, ending at the curve's value where the region cuts it", () => {
    // saw tooth 0 → 100 over 400 ms, drawn twice; region 1000 ms
    const keys = anchored(
      [key(0, 0), key(399, 100), key(400, 0), key(799, 100), key(800, 0)],
      1000
    );
    const p = findPattern(keys, 1000)!;
    expect(p.periodMs).toBe(400);
    const last = p.filled[p.filled.length - 1];
    expect(last.t).toBe(1000);
    expect(last.v as number).toBeCloseTo(50, 0);
  });

  it("follows whole-ms beat times and stops at a point off the pattern (song 265787543 region 17, Size)", () => {
    const pts: [number, number][] = [
      [0, 100],
      [469, 100],
      [469, 50],
      [938, 50],
      [938, 100],
      [1406, 100],
      [1406, 50],
      [1875, 50],
      [1875, 100],
      [2344, 105],
      [2344, 50],
      [2813, 50],
      [2813, 100],
      [5156, 100]
    ];
    const keys = pts.map(([t, v]) => key(t, v));
    const p = findPattern(keys, 5156)!;
    expect(p.endMs).toBe(1875);
    expect(p.periodMs).toBeCloseTo(937.5, 6);
    // every point at 100 or 50 (the 105 is gone), in time order, a square wave to the end
    expect(p.filled.every((k) => k.v === 100 || k.v === 50)).toBe(true);
    expect(p.filled.every((k, i) => i === 0 || k.t >= p.filled[i - 1].t)).toBe(true);
    // 5156 ms = 5 whole cycles (two points at 50 each) and half a cycle at 100
    expect(p.filled.filter((k) => k.v === 50).length).toBe(2 * 5);
  });

  it("repeats up to a dragged handle and keeps the old curve after it", () => {
    const keys = anchored(
      [key(0, -2), key(250, -1), key(500, -2), key(750, -1), key(1000, 0)],
      4000,
      true
    );
    const p = findPattern(keys, 4000, true)!;
    expect(p.until(2000).map((k) => [k.t, k.v])).toEqual([
      ...Array.from({ length: 8 }, (_, i) => [i * 250, i % 2 ? -1 : -2]),
      [2000, 0],
      [4000, 0]
    ]);
    // back to where the repeats end: the curve as it was
    expect(p.until(1000)).toEqual(keys);
  });

  it("finds nothing in a curve drawn once, a flat one, or one already repeated to the end", () => {
    expect(findPattern(anchored([key(0, 0), key(500, 100)], 4000), 4000)).toBeNull();
    expect(findPattern(anchored([key(0, 5), key(500, 5), key(1000, 5)], 4000), 4000)).toBeNull();
    const full = anchored(
      Array.from({ length: 8 }, (_, i) => key(i * 500, i % 2)),
      4000,
      true
    );
    expect(findPattern(full, 4000, true)).toBeNull();
  });

  it("drags back to fewer repeats: the repeats left out go, the rest stays", () => {
    // staircase every 500 ms, drawn twice, then held at 0 to the end (4000 ms)
    const drawn = anchored(
      [key(0, -2), key(250, -1), key(500, -2), key(750, -1), key(1000, 0)],
      4000,
      true
    );
    // extended to 3000 ms, then found again: its handle starts at 3000
    const extended = findPattern(drawn, 4000, true)!.until(3000);
    const again = findPattern(extended, 4000, true)!;
    expect(again.endMs).toBe(3000);
    // dragged back to 1500: three repeats, then the held 0
    const back = again.until(1500);
    expect(back.map((k) => [k.t, k.v])).toEqual([
      ...Array.from({ length: 6 }, (_, i) => [i * 250, i % 2 ? -1 : -2]),
      [1500, 0],
      [4000, 0]
    ]);
    // never below two repeats
    expect(again.until(100)).toEqual(again.until(1000));
  });
});
