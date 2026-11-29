import { laneValue } from "@backend/nest/features/led/automation";
import {
  addPoint,
  anchored,
  isAnchor,
  movePoint,
  removePoint,
  setBend,
  setValue,
  snapGrid,
  snapTo,
  subdivide
} from "@render/components/curve-lanes/curve-keys";
import { describe, expect, it } from "vitest";

const k = (t: number, v: number, bend = 0) => ({ t, v, bend });

describe("curve keys", () => {
  it("adds anchors on both edges without changing how the lane plays", () => {
    const keys = [k(3000, 200), k(1000, 50, 0.5)];
    const out = anchored(keys, 4000);
    expect(out.map((x) => [x.t, x.v])).toEqual([
      [0, 50],
      [1000, 50],
      [3000, 200],
      [4000, 200]
    ]);
    for (const t of [0, 500, 1000, 2000, 3500, 4000])
      expect(laneValue(out, t)).toBeCloseTo(laneValue([...keys].reverse(), t) as number);
  });

  it("pulls points past the region's end back onto it", () => {
    expect(anchored([k(0, 1), k(6000, 2)], 4000).map((x) => x.t)).toEqual([0, 4000]);
  });

  it("moves anchors only up and down, other points only between their neighbours", () => {
    const keys = [k(0, 0), k(1000, 100), k(4000, 0)];
    expect(isAnchor(keys, 0) && isAnchor(keys, 2) && !isAnchor(keys, 1)).toBe(true);
    expect(movePoint(keys, 2, 3000, 255, 4000)[2]).toEqual(k(4000, 255));
    expect(movePoint(keys, 1, 9000, 50, 4000)[1]).toEqual(k(4000, 50));
    expect(movePoint(keys, 1, 2500, 50, 4000)[1]).toEqual(k(2500, 50));
  });

  it("closes a staircase with an end anchor that follows its last step", () => {
    const stairs = anchored([k(0, -1), k(2000, 1), k(4000, 2)], 4000, true);
    // the step on the region's end never plays: the end anchor takes the last step's value
    expect(stairs.map((x) => [x.t, x.v])).toEqual([
      [0, -1],
      [2000, 1],
      [4000, 1]
    ]);
    expect(anchored([k(1000, 3)], 4000, true).map((x) => x.t)).toEqual([0, 1000, 4000]);
    expect(isAnchor(stairs, 1)).toBe(false);
    expect(isAnchor(stairs, 2)).toBe(true);
    // the last step and the end anchor change value together
    expect(setValue(stairs, 2, 3, true).map((x) => x.v)).toEqual([-1, 3, 3]);
    expect(movePoint(stairs, 1, 9000, 0, 4000, true).map((x) => [x.t, x.v])).toEqual([
      [0, -1],
      [4000, 0],
      [4000, 0]
    ]);
    expect(removePoint(stairs, 1, true)?.map((x) => [x.t, x.v])).toEqual([
      [0, -1],
      [4000, -1]
    ]);
  });

  it("adds points in time order and removes only the ones between the anchors", () => {
    const keys = addPoint([k(0, 0), k(4000, 0)], 2000, 80);
    expect(keys.map((x) => x.t)).toEqual([0, 2000, 4000]);
    expect(removePoint(keys, 1)?.map((x) => x.t)).toEqual([0, 4000]);
    expect(removePoint(keys, 0)).toBeNull();
  });

  it("keeps bends within -1..1 and snaps to the nearest candidate", () => {
    expect(setBend([k(0, 0), k(1, 1)], 0, 3)[0].bend).toBe(1);
    expect(snapTo(1240, [0, 500, 1000, 1500])).toBe(1000);
    expect(snapTo(1240, [])).toBe(1240);
  });

  it("splits beats into quarter beats, following tempo changes", () => {
    expect(subdivide([0, 400, 1200], 4)).toEqual([0, 100, 200, 300, 400, 600, 800, 1000, 1200]);
    expect(subdivide([], 4)).toEqual([]);
  });

  it("snaps to quarter beats only when they are far enough apart on screen", () => {
    const beats = [0, 500, 1000];
    expect(snapGrid(beats, 4, 100)).toEqual([0, 125, 250, 375, 500, 625, 750, 875, 1000]);
    expect(snapGrid(beats, 4, 150)).toEqual(beats);
    expect(snapGrid([700], 4, 10)).toEqual([700]);
  });
});
