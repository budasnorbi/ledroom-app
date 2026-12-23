import type { Region } from "@backend/nest/features/led/led.types";
import { offMarkOf, offMarksText } from "@backend/nest/features/led/off-marks";
import { describe, expect, it } from "vitest";

const region = (id: string, layer: number, startMs: number, endMs: number, extra = {}) =>
  ({
    id,
    songId: "s",
    label: `L${id}`,
    startMs,
    endMs,
    deviceId: "d",
    segId: 0,
    layer,
    effect: { fx: 1, fxName: "Fest Beams In", col: [] },
    ...extra
  }) as unknown as Region;

describe("offMarkOf (the M key during playback)", () => {
  const regions = [
    region("top", 2, 0, 5000),
    region("base", 0, 1000, 3000),
    region("copy", 1, 1000, 3000, { parentId: "orig" }),
    region("later", 0, 3000, 6000),
    region("hidden", 1, 0, 9000, { hidden: true })
  ];

  it("keeps the visible regions on air, lowest layer first, with the generator's reasons", () => {
    const mark = offMarkOf(regions, 2999.6, { base: "kick pulse", orig: "hats shimmer" }, "now");
    expect(mark.ms).toBe(3000);
    expect(mark.regions.map((r) => r.id)).toEqual(["base", "copy", "top"]);
    expect(mark.regions[0]).toEqual({
      id: "base",
      label: "Lbase",
      layer: 1,
      effect: "Beams In",
      why: "kick pulse"
    });
    // a linked copy takes its original's reason
    expect(mark.regions[1].why).toBe("hats shimmer");
  });

  it("formats the marks as one note for Claude", () => {
    const text = offMarksText("s", "Song", [
      offMarkOf(regions, 59990, {}, "now"),
      offMarkOf(regions, 2000, { base: "kick" }, "now")
    ]);
    expect(text).toContain('LEDroom off marks · song s "Song"');
    expect(text).toContain("Off at 1:00.0\n- nothing on air");
    expect(text).toContain(
      'Off at 0:02.0\n- layer 1 · region base "Lbase" · Beams In\n  Generator: kick'
    );
  });
});
