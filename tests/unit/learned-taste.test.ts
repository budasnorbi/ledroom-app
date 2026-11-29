import { learnedTaste, regionKind } from "@render/utils/learned-taste";
import { describe, expect, it } from "vitest";

describe("learnedTaste", () => {
  it("learns nothing from no edits", () => {
    expect(learnedTaste(null).drop).toEqual({ liked: [], disliked: [] });
  });

  it("likes what the user keeps choosing and dislikes what they keep replacing, per section kind", () => {
    const learned = learnedTaste({
      kept: { drop: { "Fest Bars": 1 } },
      replaced: { drop: { "Fest Bars": 4, "Fest Gate": 3 }, calm: { "Fest Noise": 1 } },
      chosen: { drop: { "Fest Laser": 2, "Fest Gate": 2 } }
    });
    expect(learned.drop.liked).toEqual(["Fest Laser"]);
    // Bars: replaced 4 times but kept once (4 ≥ 2·1); Gate: chosen as often as replaced
    expect(learned.drop.disliked).toEqual(["Fest Bars"]);
    expect(learned.calm).toEqual({ liked: [], disliked: [] });
  });

  it("needs a few edits before it decides", () => {
    const learned = learnedTaste({
      kept: {},
      replaced: { drop: { "Fest Bars": 2 } },
      chosen: { drop: { "Fest Laser": 1 } }
    });
    expect(learned.drop).toEqual({ liked: [], disliked: [] });
  });
});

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
