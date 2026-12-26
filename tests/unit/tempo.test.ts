import { cyclePosition, regionClockAt } from "@backend/nest/features/led/automation";
import type { Region } from "@backend/nest/features/led/led.types";
import { applyLook, lookFromRegion } from "@backend/nest/features/led/look-library";
import { resolveRegions, songGrid } from "@backend/nest/features/led/region-links";
import { buildShow, type ShowTarget } from "@backend/nest/features/led/show-upload";
import { beatMsAt, beatsAt, bpmAt, steadyTempo, tempoOf } from "@backend/nest/features/led/tempo";
import { decodeGlideShow, holdBlock } from "@backend/nest/features/led/wled.stream";
import { DEFAULT_WLED_EFFECT } from "@render/utils/wled-fxdata";
import { describe, expect, it } from "vitest";

/** 8 beats at 120 BPM, then 8 at 60, as rekordbox writes them (25 ms encoder delay). */
const beats = Array.from({ length: 16 }, (_, i) => ({
  beatWithinBar: (i % 4) + 1,
  bpm: i < 8 ? 120 : 60,
  offsetMs: 125 + (i < 8 ? i * 500 : 4000 + (i - 8) * 1000)
}));
const grid = { bpm: 120, startOffsetMs: 125, beats, encoderDelayMs: 25 };
const tempo = tempoOf(grid);
const region = (over: Partial<Region["effect"]> = {}, more: Partial<Region> = {}) =>
  ({
    ...{ id: "r", songId: "s", label: "", startMs: 100, endMs: 12_100 },
    effect: { ...DEFAULT_WLED_EFFECT, fx: 1, clock: true, period: 1, ...over },
    ...more
  }) as Region;

describe("songs whose tempo changes", () => {
  it("counts the song's own beats, before the first one too", () => {
    expect(tempo).toHaveLength(2);
    beats.forEach((b, i) => expect(beatsAt(tempo, b.offsetMs - 25)).toBeCloseTo(i));
    expect(beatsAt(tempo, -400)).toBeCloseTo(-1);
  });

  it("a song with one tempo has one point", () => {
    expect(tempoOf({ ...grid, beats: beats.slice(0, 8) })).toEqual(steadyTempo(500, 100));
    expect(tempoOf({ ...grid, beats: [] })).toEqual(steadyTempo(500, 100));
  });

  it("follows beats that are uneven within one BPM", () => {
    const moved = beats
      .slice(0, 8)
      .map((b, i) => ({ ...b, offsetMs: b.offsetMs + (i > 4 ? 90 : 0) }));
    const uneven = tempoOf({ ...grid, beats: moved });
    moved.forEach((b, i) => expect(beatsAt(uneven, b.offsetMs - 25)).toBeCloseTo(i));
  });

  it("a beat moved by hand is no other speed: rekordbox shows the same BPM", () => {
    const moved = beats
      .slice(0, 8)
      .map((b, i) => ({ ...b, offsetMs: b.offsetMs + (i > 4 ? 90 : 0) }));
    const uneven = tempoOf({ ...grid, beats: moved });
    for (let ms = 0; ms < 5000; ms += 50) expect(bpmAt(uneven, ms)).toBeCloseTo(120);
    expect(beats.map((b) => Math.round(bpmAt(tempo, b.offsetMs - 25)))).toEqual(
      beats.map((_, i) => (i < 8 ? 120 : 60))
    );
  });

  it("finds a change looked up a rounding error too early", () => {
    expect(beatMsAt(tempo, tempo[1].ms - 1e-9)).toBeCloseTo(1000);
  });

  it("puts the steps of a saved look on the beats across the change", () => {
    const key = (t: number, v: number) => ({ t, v, bend: 0 });
    const source = region(
      {},
      { endMs: 8100, automation: { period: [0, 1, 2, 3].map((v) => key(v * 2000, v / 3)) } }
    );
    const look = lookFromRegion(
      source,
      { id: "l", name: "Steps", kind: null, effectName: "Solid" },
      null
    );
    const put = applyLook(look, region(), {
      effects: ["Solid"],
      palette: null,
      grid: songGrid(grid)
    })!;
    const times = songGrid(grid).beatTimesMs;
    const steps = put.automation!.period!.map((k) => k.t + put.startMs);
    expect(steps).toHaveLength(4);
    for (const s of steps)
      expect(Math.min(...times.map((b) => Math.abs(b - s)))).toBeLessThan(1e-6);
  });

  it("starts a cycle on every beat, at that beat's length", () => {
    beats.forEach((b, i) => {
      const clock = regionClockAt(region(), tempo, b.offsetMs - 25 - 100);
      expect(clock.position).toBeCloseTo(i);
      expect(clock.periodMs).toBeCloseTo(i < 8 ? 500 : 1000);
    });
  });

  it("follows the beats with a period and a direction curve too", () => {
    const at = (automation: Region["automation"]) =>
      cyclePosition(region().effect, automation, tempo, 6000, 100);
    const key = (t: number, v: number) => ({ t, v, bend: 0 });
    expect(at({ period: [key(0, 0), key(4000, 1)] })).toBeCloseTo(8 + 1); // 2 beats a cycle from beat 8
    expect(at({ dir: [key(0, 0.5), key(12_000, 0.5)] })).toBeCloseTo(5);
  });

  it("fits whole cycles into a region across the change", () => {
    const fitted = resolveRegions([region({ periodFit: 4 })], songGrid(grid)).regions[0];
    expect(regionClockAt(fitted, tempo, 12_000).position).toBeCloseTo(4);
  });

  it.each([{ glides: true }, { glides: false }])("is uploaded in time (%o)", ({ glides }) => {
    const target: ShowTarget = {
      ...{ deck: 0, ownSegIds: [0], windows: true, tempo, glides },
      placeOf: () => ({ flip: false }),
      layerId: (id) => id
    };
    const { body } = buildShow([region()], target)!;
    const frames = glides
      ? decodeGlideShow(body)
      : Array.from({ length: body.readUInt32LE(12) }, (_, i) => ({
          ms: body.readFloatLE(16 + i * 42),
          block: body.subarray(20 + i * 42, 58 + i * 42)
        }));
    for (let i = 0; i < 16; i++) {
      const ms = beats[i].offsetMs - 25 + 200;
      const frame = frames.findLast((f) => f.ms <= ms)!;
      const position = holdBlock(frame.block, ms - frame.ms).readInt32LE(24) / 65536;
      expect(position).toBeCloseTo(i + 200 / (i < 8 ? 500 : 1000), 2);
    }
  });
});
