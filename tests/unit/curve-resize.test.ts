import { fitAutomation, laneValue } from "@backend/nest/features/led/automation";
import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { NO_GRID, resolveChild } from "@backend/nest/features/led/region-links";
import { describe, expect, it } from "vitest";

/** A build that starts slow and ends fast: a curve bent by hand from the region's start. */
const build = [
  { t: 0, v: 0, bend: 1 },
  { t: 8000, v: 255, bend: 0 }
];

describe("a bent curve keeps its bend on another length", () => {
  it("a region whose end is dragged longer keeps the bend of its first point", () => {
    const { bri } = fitAutomation(
      { bri: build },
      { startMs: 0, endMs: 8000 },
      { startMs: 0, endMs: 10000 }
    );
    // the song time and the points there are the same: so must the value be
    expect(laneValue(bri, 4000)).toBeCloseTo(laneValue(build, 4000) as number);
  });

  it("a linked copy of another length keeps the bend of its original", () => {
    const parent = {
      id: "p",
      songId: "s",
      label: "Build",
      startMs: 0,
      endMs: 8000,
      effect: DEFAULT_WLED_EFFECT,
      automation: { bri: build }
    };
    const child = { id: "c", songId: "s", parentId: "p", startMs: 20000, endMs: 30000 };
    const { automation } = resolveChild(child, parent, NO_GRID);
    expect(laneValue(automation!.bri, 4000)).toBeCloseTo(laneValue(build, 4000) as number);
  });
});
