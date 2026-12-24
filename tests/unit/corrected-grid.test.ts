import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import type { Region } from "@backend/nest/features/led/led.types";
import { resolveRegions, type SongGrid } from "@backend/nest/features/led/region-links";
import { describe, expect, it } from "vitest";

const region = (id: string, startMs: number, endMs: number, effect: object): Region => ({
  id,
  songId: "s",
  label: id,
  startMs,
  endMs,
  effect: { ...DEFAULT_WLED_EFFECT, fx: 5, clock: true, ...effect }
});
const gridOf = (beatMs: number, firstBar: number): SongGrid => ({
  bpm: 60000 / beatMs,
  beatTimesMs: Array.from({ length: 64 }, (_, i) => i * beatMs),
  firstBarMs: firstBar * beatMs
});

describe("a grid corrected in rekordbox after the show was made", () => {
  it("downbeat moved: an original keeps to the bars like its linked copy", () => {
    // made on bars from 0: both start on a bar
    const original = region("p", 8000, 12000, { period: 4, phase: 0 });
    const copy = { id: "c", songId: "s", startMs: 16000, endMs: 20000, parentId: "p" };
    const { regions } = resolveRegions([original, copy], gridOf(500, 1));
    const [p, c] = regions.map((r) => r.effect.phase);
    expect(c).toBe(0.75); // the copy follows the new bars
    expect(p).toBe(0.75);
  });

  it("tempo doubled: an original fitted to its region still runs once through it", () => {
    // 8 beats at 60 BPM = 8 s, one cycle
    const original = region("p", 0, 8000, { period: 8, periodFit: 1 });
    const copy = { id: "c", songId: "s", startMs: 8000, endMs: 16000, parentId: "p" };
    const { regions } = resolveRegions([original, copy], gridOf(500, 0));
    const [p, c] = regions.map((r) => r.effect.period);
    expect(c).toBe(16); // 8 s at 120 BPM
    expect(p).toBe(16);
  });
});
