import { describe, expect, it } from "vitest";
import {
  mixOutPoint,
  snapToDownbeat,
  transitionSide,
  type GridBeat,
  type TransitionSide
} from "../../src/backend/nest/features/set-builder/transition-plan";

/** A constant-tempo grid: first beat at `firstS`, a downbeat every 4 beats. */
const grid = (bpm: number, lengthS: number, firstS = 0): GridBeat[] => {
  const beats: GridBeat[] = [];
  for (let i = 0; firstS + (i * 60) / bpm < lengthS; i++) {
    beats.push({ timeS: firstS + (i * 60) / bpm, bar: (i % 4) + 1, bpm });
  }
  return beats;
};

const side = (p: Partial<TransitionSide> & { bpm: number; lengthS: number }): TransitionSide => ({
  grid: grid(p.bpm, p.lengthS),
  mix: null,
  delayS: 0,
  ...p
});

describe("snapToDownbeat", () => {
  it("moves a time to the nearest bar start, or leaves it without a grid", () => {
    const g = grid(120, 60); // a downbeat every 2 s
    expect(snapToDownbeat(g, 9.4)).toBe(10);
    expect(snapToDownbeat(g, 8.9)).toBe(8);
    expect(snapToDownbeat(null, 9.4)).toBe(9.4);
  });
});

describe("mixOutPoint", () => {
  it("is the downbeat at the last hot cue (the outro's start)", () => {
    // 120 BPM: downbeats every 2 s; the cue a little off the grid
    const a = side({ bpm: 120, lengthS: 300, mix: { mixInS: 30, mixOutS: 240.3 } });
    expect(mixOutPoint(a)).toBe(240);
  });

  it("without a usable last cue: 32 beats before the end, on a downbeat", () => {
    const beat = 60 / 128;
    expect(mixOutPoint(side({ bpm: 128, lengthS: 300 }))).toBeCloseTo(
      snapToDownbeat(grid(128, 300), 300 - 32 * beat)
    );
    // a last cue right at the end marks no outro
    const late = side({ bpm: 128, lengthS: 300, mix: { mixInS: 0, mixOutS: 299.5 } });
    expect(mixOutPoint(late)).toBeCloseTo(snapToDownbeat(grid(128, 300), 300 - 32 * beat));
  });

  it("without a grid: the cue itself, or the track's BPM for the 32 beats", () => {
    expect(
      mixOutPoint(side({ bpm: 120, lengthS: 300, grid: null, mix: { mixInS: 0, mixOutS: 241.7 } }))
    ).toBe(241.7);
    expect(mixOutPoint(side({ bpm: 120, lengthS: 300, grid: null }))).toBe(300 - 16);
  });

  it("reads rekordbox's song data: grid times and the encoder delay", () => {
    const s = transitionSide(
      { bpm: 120, lengthS: 10, mix: null },
      {
        encoderDelayMs: 26,
        beatGrid: { beats: [{ offsetMs: 500, beatWithinBar: 1, bpm: 120 }] }
      }
    );
    expect(s.grid).toEqual([{ timeS: 0.5, bar: 1, bpm: 120 }]);
    expect(s.delayS).toBeCloseTo(0.026);
    expect(transitionSide({ bpm: 120, lengthS: 10, mix: null }, null).grid).toBeNull();
  });
});
