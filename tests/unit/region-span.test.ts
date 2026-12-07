import { describe, expect, it } from "vitest";
import { formatSongTime, regionSpanText } from "@renderer/utils/region-span";

describe("formatSongTime", () => {
  it("formats m:ss.s", () => {
    expect(formatSongTime(0)).toBe("0:00.0");
    expect(formatSongTime(5000)).toBe("0:05.0");
    expect(formatSongTime(62_300)).toBe("1:02.3");
    expect(formatSongTime(3_600_000)).toBe("60:00.0");
  });

  it("carries the minute when the tenths round up to 60", () => {
    // 59.99 s rounds to 60.0 tenths, which must roll over to 1:00.0
    expect(formatSongTime(59_950)).toBe("1:00.0");
    expect(formatSongTime(59_990)).toBe("1:00.0");
    expect(formatSongTime(119_990)).toBe("2:00.0");
  });

  it("clamps negative times to zero", () => {
    expect(formatSongTime(-500)).toBe("0:00.0");
  });
});

describe("regionSpanText", () => {
  const bars = [0, 2000, 4000, 6000, 8000];

  it("counts whole bars between the edges", () => {
    expect(regionSpanText({ startMs: 0, endMs: 8000 }, bars)).toBe("4 bars · 0:00.0–0:08.0");
    expect(regionSpanText({ startMs: 2000, endMs: 4000 }, bars)).toBe("1 bar · 0:02.0–0:04.0");
  });

  it("says 'under 1 bar' for a region between two bar lines", () => {
    expect(regionSpanText({ startMs: 500, endMs: 1500 }, bars)).toBe(
      "under 1 bar · 0:00.5–0:01.5"
    );
  });

  it("tolerates snapped edges within a frame", () => {
    expect(regionSpanText({ startMs: 10, endMs: 7990 }, bars)).toBe("4 bars · 0:00.0–0:08.0");
  });

  it("gives only the times without bar lines", () => {
    expect(regionSpanText({ startMs: 0, endMs: 8000 }, [])).toBe("0:00.0–0:08.0");
  });
});
