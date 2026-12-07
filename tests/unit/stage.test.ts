import { describe, expect, it } from "vitest";
import {
  GRID_SIZE,
  WORLD_HEIGHT,
  WORLD_WIDTH,
  nextStripY,
  placeDevices,
  stripLedCount,
  stripsBounds
} from "@renderer/utils/stage";

const device = (id: string, x: number | null, y: number | null) =>
  ({ id, name: id, host: id, x, y, rotation: 0 }) as never;

describe("stripLedCount", () => {
  it("defaults to 60 until the catalog is known", () => {
    expect(stripLedCount(undefined)).toBe(60);
    expect(stripLedCount({ ledCount: 144 } as never)).toBe(144);
  });
});

describe("nextStripY", () => {
  it("starts a quarter down the stage and steps by the gap", () => {
    expect(nextStripY(0)).toBe(WORLD_HEIGHT / 4);
    expect(nextStripY(300)).toBe(360);
  });

  it("snaps to the grid", () => {
    expect(nextStripY(305)).toBe(360);
    expect(nextStripY(311)).toBe(380);
  });
});

describe("placeDevices", () => {
  it("keeps placed devices and stacks unplaced ones below", () => {
    const out = placeDevices([device("a", 100, 200), device("b", null, null)]);
    expect(out[0]).toMatchObject({ id: "a", x: 100, y: 200 });
    expect(out[1]).toMatchObject({ id: "b", x: WORLD_WIDTH / 2, y: 260 });
  });

  it("stacks several unplaced devices without overlapping", () => {
    const out = placeDevices([
      device("a", null, null),
      device("b", null, null),
      device("c", null, null)
    ]);
    const ys = out.map((d) => d.y);
    expect(new Set(ys).size).toBe(3);
  });

  it("stays on the grid", () => {
    const out = placeDevices([device("a", null, null)]);
    expect(out[0].y % GRID_SIZE).toBe(0);
  });
});

describe("stripsBounds", () => {
  it("is null for no strips", () => {
    expect(stripsBounds([])).toBeNull();
  });

  it("covers an unrotated strip", () => {
    const b = stripsBounds([{ x: 100, y: 50, rotation: 0, length: 200 }])!;
    expect(b).toEqual({ minX: 0, minY: 43, maxX: 200, maxY: 57 });
  });

  it("covers a rotated strip", () => {
    const b = stripsBounds([{ x: 0, y: 0, rotation: 90, length: 200 }])!;
    expect(Math.round(b.minY)).toBe(-100);
    expect(Math.round(b.maxY)).toBe(100);
    expect(Math.round(b.minX)).toBe(-7);
    expect(Math.round(b.maxX)).toBe(7);
  });
});
