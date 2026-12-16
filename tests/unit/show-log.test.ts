import type { Region as LedRegion } from "@backend/nest/features/led/led.types";
import type { EffectControlsInfo } from "@backend/nest/features/led/show-example";
import { beatAt, describeShow, examplesOf, regionLook } from "@render/utils/show-log";
import { describe, expect, it } from "vitest";

const CONTROLS: Record<string, EffectControlsInfo> = {
  "Fest Laser": {
    sliders: [{ key: "ix", label: "Width" }],
    options: [{ key: "o2", label: "Mirror" }]
  }
};
const EFFECTS = ["Solid", "Fest Laser"];

const region = (id: string, startMs: number, endMs: number, fx = 0): LedRegion => ({
  id,
  songId: "s",
  label: id,
  startMs,
  endMs,
  deviceId: "d",
  segId: 0,
  effect: {
    fx,
    sx: 128,
    ix: 40,
    c1: 0,
    c2: 0,
    c3: 0,
    o1: false,
    o2: true,
    o3: false,
    pal: 0,
    col: [
      [255, 0, 0],
      [0, 0, 255],
      [0, 0, 0]
    ]
  }
});

describe("show log", () => {
  const beatMs = Array.from({ length: 64 }, (_, i) => i * 500);
  const music = {
    beatMs,
    structure: { energy: beatMs.map(() => 0.5), bass: beatMs.map(() => 0.25) },
    labels: beatMs.map((_, i) => (i < 32 ? ("calm" as const) : ("drop" as const)))
  };

  it("finds the beat of a region edge, the song's end being the beat count", () => {
    expect(beatAt(beatMs, 0)).toBe(0);
    expect(beatAt(beatMs, 1_240)).toBe(2);
    expect(beatAt(beatMs, 40_000)).toBe(64);
  });

  it("shows the draft's Solid regions as unset and the user's looks with their settings", () => {
    expect(regionLook(region("a", 0, 1000), EFFECTS, CONTROLS)).toBeNull();
    expect(regionLook(region("b", 0, 1000, 1), EFFECTS, CONTROLS)).toEqual({
      effect: "Fest Laser",
      params: { ix: 40 },
      options: { o2: true },
      curves: []
    });
  });

  it("describes the show with the music under each region, and keeps only set ones as examples", () => {
    const show = describeShow(
      [region("a", 0, 16_000), region("b", 16_000, 40_000, 1)],
      music,
      EFFECTS,
      CONTROLS
    );
    expect(show.map((r) => [r.kind, r.startBeat, r.beats, r.look?.effect ?? null])).toEqual([
      ["calm", 0, 32, null],
      ["drop", 32, 32, "Fest Laser"]
    ]);
    expect(examplesOf(show)).toHaveLength(1);
  });

  it("logs where a region starts and the stems under it", () => {
    const withStems = {
      ...music,
      structure: { ...music.structure, stems: { bass: beatMs.map((_, i) => (i < 48 ? 0 : 1)) } }
    };
    const [example] = examplesOf(
      describeShow([region("b", 16_000, 40_000, 1)], withStems, EFFECTS, CONTROLS)
    );
    expect(example).toMatchObject({
      kind: "drop",
      startBeat: 32,
      beats: 32,
      stems: { bass: "09" }
    });
    expect(example).not.toHaveProperty("index");
  });
});
