import type { Region as LedRegion } from "@backend/nest/features/led/led.types";
import { checkRefine } from "@backend/nest/features/show-director/show-director.service";
import type {
  EffectControlsInfo,
  ExampleRegion,
  RefineRegion
} from "@backend/nest/features/show-director/show-plan";
import {
  beatAt,
  describeShow,
  examplesOf,
  pickExamples,
  redoGroups,
  regionLook
} from "@render/utils/ai-refine";
import { draftPhrases, draftShow, PHRASE_BEATS } from "@render/utils/draft-show";
import { describe, expect, it } from "vitest";

const CONTROLS: Record<string, EffectControlsInfo> = {
  "Fest Laser": {
    sliders: [{ key: "ix", label: "Width" }],
    options: [{ key: "o2", label: "Mirror" }]
  }
};
const EFFECTS = ["Solid", "Fest Laser"];
const FXDATA = ["", "Fest Laser@Speed,Width;!,!;!;;o2=0"];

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

describe("draftPhrases", () => {
  it("cuts the detected sections into phrases of at most 16 bars", () => {
    const kind = [
      ...new Array<"calm">(80).fill("calm"),
      ...new Array<"build">(16).fill("build"),
      ...new Array<"drop">(64).fill("drop")
    ];
    const phrases = draftPhrases(kind.length, { kind, gap: kind.map(() => false) });
    expect(phrases).toEqual([
      { start: 0, end: PHRASE_BEATS, kind: "intro" },
      { start: PHRASE_BEATS, end: 80, kind: "intro" },
      { start: 80, end: 96, kind: "build" },
      { start: 96, end: 160, kind: "drop" }
    ]);
  });

  it("uses the hand-made marks, and joins a too short section to the one before", () => {
    const kind = new Array<"calm">(64).fill("calm");
    const phrases = draftPhrases(64, { kind, gap: kind.map(() => false) }, [
      { beat: 16, kind: "drop" },
      { beat: 48, kind: "break" },
      { beat: 50, kind: "drop" }
    ]);
    expect(phrases).toEqual([
      { start: 0, end: 16, kind: "intro" },
      { start: 16, end: 50, kind: "drop" },
      { start: 50, end: 64, kind: "drop" }
    ]);
  });

  it("makes Solid regions over the phrases in the main color on black", () => {
    const kind = [...new Array<"calm">(32).fill("calm"), ...new Array<"drop">(32).fill("drop")];
    const regions = draftShow({
      songId: "s",
      deviceId: "d",
      durationMs: 32_500,
      beatMs: kind.map((_, i) => i * 500),
      structure: { kind, gap: kind.map(() => false) },
      effects: EFFECTS,
      fxdata: FXDATA,
      color: [255, 0, 0]
    });
    const onBlack = [
      [255, 0, 0],
      [0, 0, 0],
      [0, 0, 0]
    ];
    expect(regions.map((r) => [r.label, r.startMs, r.endMs, r.effect.fx, r.effect.col])).toEqual([
      ["Intro", 0, 16_000, 0, onBlack],
      ["Drop", 16_000, 32_500, 0, onBlack]
    ]);
  });
});

describe("AI refine", () => {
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

  it("redoes neighbours two at a time, never across a gap or a tiny region", () => {
    const r = (startBeat: number, beats: number) => ({ startBeat, beats }) as RefineRegion;
    expect(redoGroups([r(0, 16), r(16, 16), r(32, 16), r(64, 16), r(80, 2), r(82, 16)])).toEqual([
      [0, 1],
      [2],
      [3],
      [5]
    ]);
  });

  it("takes examples from other songs, newest first, a few per kind", () => {
    const ex = (kind: ExampleRegion["kind"]) => ({ kind }) as ExampleRegion;
    const songs = [
      { songId: "old", regions: new Array(10).fill(ex("drop")) },
      { songId: "s", regions: [ex("calm")] },
      { songId: "new", regions: [ex("calm"), ex("drop")] }
    ];
    const picked = pickExamples(songs, "s");
    expect(picked.filter((e) => e.kind === "calm")).toHaveLength(1);
    expect(picked.filter((e) => e.kind === "drop")).toHaveLength(6);
  });

  it("accepts an answer only when its lengths cover the redone beats", () => {
    const look = { effect: "Fest Laser", params: { ix: 300 }, options: {}, curves: [] };
    const ok = checkRefine(
      {
        reason: "x",
        regions: [
          { beats: 16, look, speed: 2 },
          { beats: 48, look, speed: 3 }
        ]
      },
      64,
      4,
      ["Fest Laser"],
      CONTROLS
    );
    expect(ok?.regions.map((r) => [r.beats, r.speed, r.look.params.ix])).toEqual([
      [16, 2, 255],
      [48, 1, 255]
    ]);
    expect(
      checkRefine({ regions: [{ beats: 32, look, speed: 1 }] }, 64, 4, ["Fest Laser"], CONTROLS)
    ).toBeNull();
    expect(
      checkRefine(
        { regions: [{ beats: 64, look: { ...look, effect: "Fest Bump" }, speed: 1 }] },
        64,
        4,
        ["Fest Laser"],
        CONTROLS
      )
    ).toBeNull();
  });
});
