import { mixPoints } from "@backend/nest/features/set-builder/mix-points";
import { describe, expect, it } from "vitest";

const A = 1;
const B = 2;
const E = 6;
const H = 9;

describe("mixPoints (the part of a track that plays on its own in a mix)", () => {
  it("runs from hot cue B to the last hot cue", () => {
    const cues = [
      { kind: A, timeS: 0 },
      { kind: B, timeS: 30 },
      { kind: H, timeS: 202 },
      { kind: E, timeS: 232 }
    ];
    expect(mixPoints(cues, 269)).toEqual({ mixInS: 30, mixOutS: 232 });
  });

  it("starts at the top without a B, or with a B past the middle", () => {
    expect(mixPoints([{ kind: E, timeS: 250 }], 300)).toEqual({ mixInS: 0, mixOutS: 250 });
    const lateB = [
      { kind: B, timeS: 160 },
      { kind: E, timeS: 280 }
    ];
    expect(mixPoints(lateB, 300)).toEqual({ mixInS: 0, mixOutS: 280 });
  });

  it("plays to the end when no cue is in the last 40%", () => {
    const cues = [
      { kind: B, timeS: 30 },
      { kind: H, timeS: 150 }
    ];
    expect(mixPoints(cues, 300)).toEqual({ mixInS: 30, mixOutS: 300 });
  });

  it("is the whole track without cues, nothing without a length", () => {
    expect(mixPoints([], 180)).toEqual({ mixInS: 0, mixOutS: 180 });
    expect(mixPoints([{ kind: B, timeS: 30 }], null)).toBeNull();
    expect(mixPoints([], 0)).toBeNull();
  });
});
