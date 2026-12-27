import {
  isComplete,
  PATTERN_STEP_MS,
  patternsIn,
  readPatterns,
  type StoredPatterns
} from "@backend/nest/features/song-analysis/song-patterns";
import { laneValue } from "@backend/nest/features/led/automation";
import { musicCurve, takesMusic } from "@render/components/curve-lanes/music-curve";
import fs from "fs";
import os from "os";
import path from "path";
import { describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ userData: "" }));
vi.mock("electron", () => ({ app: { getPath: () => env.userData } }));

/** 16 beats of 500 ms, the first one at 0. */
const beats = Array.from({ length: 16 }, (_, i) => i * 500);
const song = (facts: StoredPatterns["facts"]): StoredPatterns => ({ beats, facts });
const find = (stored: StoredPatterns, id: string, from = 0, to = 8000) =>
  patternsIn(stored, from, to).find((p) => p.id === id);
/** A line of notes, each `ms` long, every 20 ms. */
const line = (notes: (number | null)[], ms: number) =>
  notes.flatMap((n) => new Array<number | null>(ms / 20).fill(n));

describe("patternsIn", () => {
  it("puts a pulse on every hit, never before it", () => {
    const kick = beats.flatMap(() => [1, 0, 0, 0]);
    const { values } = find(song({ hits: { kick }, gridOffsetMs: 30 }), "kick")!;
    const at = (ms: number) => values[ms / PATTERN_STEP_MS];
    expect(at(1020)).toBe(0); // the kick comes at 1030
    expect(at(1040)).toBeGreaterThan(0.9);
    expect(at(1300)).toBe(0);
  });

  it("follows the notes between the region's own lowest and highest, a rest holds", () => {
    const none = line([null], 8000);
    const notes = { stepMs: 20, bass: none, voice: none };
    const lead = [...line([60, 72, null, 66], 1000), ...line([90], 4000)];
    const { values, kind } = find(song({ notes: { ...notes, lead } }), "lead-line", 0, 3980)!;
    expect(kind).toBe("height");
    expect([500, 1500, 2500, 3500].map((ms) => values[ms / 20])).toEqual([0, 1, 1, 0.5]);
  });

  it("leaves out what is silent, only bleeds in or stands still, and puts what moves most first", () => {
    const wave = (depth: number) =>
      Array.from({ length: 800 }, (_, i) => 0.5 + depth * Math.sin(i / 20));
    const stored = song({
      voice: { stepMs: 10, level: wave(0.5) },
      sound: { stepMs: 10, level: wave(0.2) },
      hits: { hat: beats.flatMap(() => [0, 0, 0, 0]), bass: beats.flatMap(() => [1, 0, 1, 0]) },
      stemDb: { vocals: -8, bass: -40, drums: 0, other: -9 }
    });
    expect(patternsIn(stored, 0, 8000).map((p) => p.id)).toEqual(["voice", "sound"]);
  });
});

describe("readPatterns", () => {
  it("reads the app's own copy, else an older generator run, else nothing", () => {
    env.userData = fs.mkdtempSync(path.join(os.tmpdir(), "patterns-"));
    const tmp = vi.spyOn(os, "tmpdir").mockReturnValue(env.userData);
    const write = (file: string, data: unknown) => {
      fs.mkdirSync(path.dirname(path.join(env.userData, file)), { recursive: true });
      fs.writeFileSync(path.join(env.userData, file), JSON.stringify(data));
    };
    expect(readPatterns("7")).toBeNull();
    write("ledroom-show-gen/7/deep.json", { facts: { gridOffsetMs: 5 } });
    write("ledroom-show-gen/7/song.json", { beats: [{ ms: 10 }] });
    expect(readPatterns("7")).toEqual({ beats: [10], facts: { gridOffsetMs: 5 } });
    expect(isComplete(readPatterns("7"))).toBe(false);
    const notes = { stepMs: 20, lead: [], bass: [], voice: [] };
    write("song-patterns/7.json", { beats: [1], facts: { notes } });
    expect(isComplete(readPatterns("7"))).toBe(true);
    fs.writeFileSync(path.join(env.userData, "song-patterns/7.json"), '{"beats":[1'); // cut off
    expect(readPatterns("7")?.beats).toEqual([10]);
    tmp.mockRestore();
  });
});

describe("musicCurve", () => {
  const hit = {
    kind: "level" as const,
    values: [...new Array(50).fill(0), 1, 0.5, ...new Array(48).fill(0)]
  };

  it("goes between the chosen values with few points and stays on the sound", () => {
    const keys = musicCurve("ix", hit, 20, 1980, { smooth: 0, low: 40, high: 200 });
    expect(keys.length).toBeLessThan(8);
    expect(laneValue(keys, 1000)).toBe(200);
    expect(laneValue(keys, 960)).toBe(40);
    expect(keys.at(-1)!.t).toBe(1980);
  });

  it("smoothing lengthens a hit's tail but never lights before it", () => {
    const keys = musicCurve("bri", hit, 20, 1980, { smooth: 1, low: 0, high: 255 });
    expect(laneValue(keys, 960)).toBeLessThan(5);
    expect(laneValue(keys, 1200)).toBeGreaterThan(100);
  });

  it("makes a staircase for a count, and colors between the two given", () => {
    const rise = {
      kind: "height" as const,
      values: Array.from({ length: 101 }, (_, i) => i / 100)
    };
    const steps = musicCurve("c3", rise, 20, 2000, { smooth: 0, low: 0, high: 4 });
    expect(steps.map((k) => k.v)).toEqual([0, 1, 2, 3, 4]);
    const red = musicCurve("col0", rise, 20, 2000, {
      smooth: 0,
      low: [0, 0, 255],
      high: [255, 0, 0]
    });
    expect([red[0].v, red.at(-1)!.v]).toEqual([
      [0, 0, 255],
      [255, 0, 0]
    ]);
  });

  it("is not offered for what sets an effect's pace", () => {
    expect(["period", "sx", "dir"].map((p) => takesMusic(p as never))).toEqual([
      false,
      false,
      false
    ]);
    expect(takesMusic("ix") && takesMusic("col1")).toBe(true);
  });
});
