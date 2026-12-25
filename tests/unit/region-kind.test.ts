import { regionKind } from "@render/utils/song-structure";
import { describe, expect, it } from "vitest";

describe("regionKind", () => {
  it("is the kind of most beats under the region", () => {
    const structure = { kind: ["calm", "calm", "build", "drop", "drop", "drop"] as const };
    const beatMs = [0, 500, 1000, 1500, 2000, 2500];
    expect(regionKind({ startMs: 900, endMs: 3000 }, { kind: [...structure.kind] }, beatMs)).toBe(
      "drop"
    );
    expect(regionKind({ startMs: 0, endMs: 1000 }, { kind: [...structure.kind] }, beatMs)).toBe(
      "calm"
    );
    expect(
      regionKind({ startMs: 9000, endMs: 9500 }, { kind: [...structure.kind] }, beatMs)
    ).toBeNull();
  });
});
