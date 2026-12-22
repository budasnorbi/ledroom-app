import type { Region } from "@backend/nest/features/led/led.types";
import { festOwners } from "@render/utils/stage-frames";
import { DEFAULT_WLED_EFFECT } from "@render/utils/wled-fxdata";
import { describe, expect, it } from "vitest";

const region = (
  id: string,
  startMs: number,
  endMs: number,
  extra: Partial<Region> = {}
): Region => ({
  id,
  songId: "s",
  label: id,
  startMs,
  endMs,
  deviceId: "d",
  segId: 0,
  effect: { ...DEFAULT_WLED_EFFECT, fx: 7, clock: true, period: 1 },
  ...extra
});

describe("Stage preview: regions on air", () => {
  // stored out of start order, as the store's record may hold them
  const regions: Record<string, Region> = {
    late: region("late", 4000, 9000),
    early: region("early", 0, 6000),
    top: region("top", 1000, 3000, { layer: 1 }),
    other: region("other", 0, 9000, { deviceId: "e" }),
    all: region("all", 2000, 2500, { deviceId: "e", allStrips: true, segId: 1 })
  };

  it("picks the region that started last per segment and layer, base layer first", () => {
    expect(festOwners("d", 500, regions).map((r) => r.id)).toEqual(["early"]);
    expect(festOwners("d", 2200, regions).map((r) => r.id)).toEqual(["early", "all", "top"]);
    // "late" started after "early" on the same segment: it wins
    expect(festOwners("d", 5000, regions).map((r) => r.id)).toEqual(["late"]);
    expect(festOwners("d", 9500, regions)).toEqual([]);
  });

  it("leaves a hidden region (eye off) out: the one under it shows", () => {
    const hidden = { ...regions, late: region("late", 4000, 9000, { hidden: true }) };
    expect(festOwners("d", 5000, hidden).map((r) => r.id)).toEqual(["early"]);
  });

  it("sees an edit: a new regions object is sorted again", () => {
    const moved = { ...regions, early: region("early", 4500, 9000) };
    expect(festOwners("d", 5000, moved).map((r) => r.id)).toEqual(["early"]);
    // the old object is unchanged
    expect(festOwners("d", 5000, regions).map((r) => r.id)).toEqual(["late"]);
  });
});
