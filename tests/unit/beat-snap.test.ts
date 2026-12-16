import { describe, expect, it } from "vitest";
import type WaveSurfer from "wavesurfer.js";
import { beatSnap, nearestIndex } from "@renderer/components/waveform/beat-snap";

const fakeWs = (duration: number, scrollWidth: number) =>
  ({
    getDuration: () => duration,
    getWrapper: () => ({ scrollWidth })
  }) as unknown as WaveSurfer;

describe("nearestIndex", () => {
  const times = [1, 2, 3, 5, 8];

  it("finds the closest entry", () => {
    expect(nearestIndex(times, 0)).toBe(0);
    expect(nearestIndex(times, 2.4)).toBe(1);
    expect(nearestIndex(times, 2.6).valueOf()).toBe(2);
    expect(nearestIndex(times, 100)).toBe(4);
  });

  it("prefers the earlier entry on a tie", () => {
    expect(nearestIndex(times, 2.5)).toBe(1);
  });
});

describe("beatSnap", () => {
  const beats = [
    { offsetMs: 1000, beatWithinBar: 1 },
    { offsetMs: 1500, beatWithinBar: 2 },
    { offsetMs: 2000, beatWithinBar: 3 },
    { offsetMs: 2500, beatWithinBar: 4 },
    { offsetMs: 3000, beatWithinBar: 1 }
  ];
  const snap = beatSnap(fakeWs(10, 1000), beats, 0, 0.5, 0);

  it("converts beat times to seconds off the encoder delay", () => {
    expect(snap.beatTimes).toEqual([1, 1.5, 2, 2.5, 3]);
    expect(snap.gridTimes(true)).toEqual([1, 3]);
  });

  it("snaps to the nearest beat or bar", () => {
    expect(snap.snapTime(1.6, false)).toBe(1.5);
    expect(snap.snapTime(2.4, false)).toBe(2.5);
    expect(snap.snapTime(2.4, true)).toBe(3);
  });

  it("snaps to half and quarter beats between the beats", () => {
    expect(snap.snapTime(1.3, false, 2)).toBe(1.25);
    expect(snap.snapTime(1.45, false, 2)).toBe(1.5);
    expect(snap.snapTime(2.9, false, 4)).toBe(2.875);
    expect(snap.snapTime(1.2, true, 4)).toBe(1); // bars ignore subdivisions
  });

  it("subdivides beats only when zoomed in far enough", () => {
    // 50 px per beat: halves (25 px) but not quarters
    expect(snap.subdivisions()).toBe(2);
    expect(beatSnap(fakeWs(10, 2000), beats, 0, 0.5, 0).subdivisions()).toBe(4);
    expect(beatSnap(fakeWs(10, 800), beats, 0, 0.5, 0).subdivisions()).toBe(1);
  });

  it("applies the encoder delay", () => {
    const s = beatSnap(fakeWs(10, 1000), beats, 200, 0.5, 0);
    expect(s.beatTimes[0]).toBeCloseTo(0.8, 10);
  });

  it("builds a fallback grid only without beat data", () => {
    const s = beatSnap(fakeWs(2.2, 1000), [], 0, 0.5, 0.1);
    s.buildFallbackGrid(2.2);
    expect(s.beatTimes).toEqual([0.1, 0.6, 1.1, 1.6, 2.1]);
    expect(s.gridTimes(true)).toEqual([0.1, 2.1]);
  });

  it("coarsens to bars when beats are under 12 px apart", () => {
    // 1000 px / 10 s * 0.5 s = 50 px per beat: not zoomed out
    expect(beatSnap(fakeWs(10, 1000), beats, 0, 0.5, 0).isZoomedOut()).toBe(false);
    // 200 px / 10 s * 0.5 = 10 px < 12: zoomed out
    expect(beatSnap(fakeWs(10, 200), beats, 0, 0.5, 0).isZoomedOut()).toBe(true);
  });

  it("is never zoomed out without a usable interval", () => {
    expect(beatSnap(fakeWs(10, 100), beats, 0, 0, 0).isZoomedOut()).toBe(false);
  });
});
