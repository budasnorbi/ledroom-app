import type { Region } from "@backend/nest/features/led/led.types";
import { MAX_REGION_LAYER } from "@backend/nest/features/led/led.constants";
import { gapOnLayer, laneAtY, laneCount, layerForNewRegion } from "@render/utils/region-lanes";
import { describe, expect, it } from "vitest";

const region = (id: string, startMs: number, endMs: number, layer?: number): Region =>
  ({
    id,
    songId: "s",
    label: id,
    startMs,
    endMs,
    deviceId: "d1",
    segId: 0,
    allStrips: true,
    layer,
    effect: { fx: 0 }
  }) as unknown as Region;
const regions = (...list: Region[]) => Object.fromEntries(list.map((r) => [r.id, r]));
const track = { deviceId: "d1", segId: 0, allStrips: true };

describe("waveform lanes", () => {
  it("shows one row per layer in use, the base row always", () => {
    expect(laneCount({})).toBe(1);
    expect(laneCount(regions(region("a", 0, 1000)))).toBe(1);
    expect(laneCount(regions(region("a", 0, 1000), region("b", 0, 1000, 2)))).toBe(3);
  });

  it("maps the click height to the lane, clamped to the rows", () => {
    expect(laneAtY(0.1, 1)).toBe(0);
    expect(laneAtY(0.9, 1)).toBe(0);
    expect(laneAtY(0.4, 2)).toBe(0);
    expect(laneAtY(0.6, 2)).toBe(1);
    expect(laneAtY(1, 3)).toBe(2);
    expect(laneAtY(-0.2, 3)).toBe(0);
  });

  it("makes the region in the clicked lane when nothing plays there", () => {
    const all = regions(region("a", 0, 1000), region("b", 0, 1000, 1));
    expect(layerForNewRegion(all, 0, 2000, track)).toBe(0);
    expect(layerForNewRegion(all, 1, 2000, track)).toBe(1);
  });

  it("goes to the lowest free layer above a region under the click, never below", () => {
    const all = regions(region("a", 0, 1000), region("b", 0, 1000, 2));
    expect(layerForNewRegion(all, 0, 500, track)).toBe(1);
    expect(layerForNewRegion(all, 1, 500, track)).toBe(1);
    // the top layer is taken: nothing above it
    expect(MAX_REGION_LAYER).toBe(2);
    expect(layerForNewRegion(all, 2, 500, track)).toBeNull();
  });

  it("gives up when every layer above is taken", () => {
    const all = regions(
      ...Array.from({ length: MAX_REGION_LAYER + 1 }, (_, l) => region(`r${l}`, 0, 1000, l))
    );
    expect(layerForNewRegion(all, 0, 500, track)).toBeNull();
    expect(layerForNewRegion(all, 0, 1500, track)).toBe(0);
  });

  it("ignores regions on another strip segment", () => {
    const other = { ...region("a", 0, 1000), segId: 1, allStrips: false };
    expect(layerForNewRegion(regions(other), 0, 500, track)).toBe(0);
  });

  it("finds the gap around a time on the lane only", () => {
    const all = regions(
      region("a", 0, 1000),
      region("b", 3000, 4000),
      region("c", 1500, 2500, 1) // another lane: not in the way
    );
    expect(gapOnLayer(all, 0, 2000, track, 10000)).toEqual({ fromMs: 1000, toMs: 3000 });
    expect(gapOnLayer(all, 1, 500, track, 10000)).toEqual({ fromMs: 0, toMs: 1500 });
    expect(gapOnLayer(all, 1, 5000, track, 10000)).toEqual({ fromMs: 2500, toMs: 10000 });
  });
});
