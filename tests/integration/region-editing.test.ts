/**
 * Integration: editing random shows the way the waveform does (resize with
 * stretched curves, fitted periods and bar alignment; pasting copies into free
 * gaps), checking the regions stay valid and on the beat.
 */
import {
  alignToBars,
  cyclePosition,
  fitAutomation,
  fitPeriod,
  isSteppedParam
} from "@backend/nest/features/led/automation";
import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { RegionInputSchema } from "@backend/nest/features/led/led.schemas";
import type { Region } from "@backend/nest/features/led/led.types";
import { clashes, freeLayer } from "@render/utils/region-clash";
import type { SectionKind, SongStructure } from "@render/utils/song-structure";
import { describe, expect, it } from "vitest";

const EFFECTS = [
  "Solid",
  "Fest Strobe",
  "Fest Gate",
  "Fest Laser",
  "Fest Comet",
  "Fest Scanner",
  "Fest Step Chase",
  "Fest Random Zones",
  "Fest Color Step",
  "Fest Pulse Wave",
  "Fest Phaser",
  "Fest Bounce",
  "Fest Meter",
  "Beat Breathe",
  "Fest Twinkle",
  "Fest Waves",
  "Fest Color Blocks",
  "Fest Alt Strobe"
];

function rng(seed: number) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A structure from runs, like the analysis gives. */
function structure(runs: [number, SectionKind][]): SongStructure {
  const s: SongStructure = { loud: [], bass: [], energy: [], kind: [], gap: [], boundaries: [0] };
  for (const [n, kind] of runs) {
    for (let i = 0; i < n; i++) {
      const e = kind === "drop" ? 0.9 : kind === "build" ? 0.6 : 0.35;
      s.kind.push(kind);
      s.energy.push(e);
      s.loud.push(e);
      s.bass.push(e);
      s.gap.push(false);
    }
    s.boundaries.push(s.kind.length);
  }
  return s;
}

/** Most beats per region: phrases of 16 beats, as a show is usually cut. */
const PHRASE_BEATS = 16;
const DROP_LOOKS: [string, number][] = [
  ["Fest Strobe", 1 / 4],
  ["Fest Laser", 1],
  ["Fest Gate", 4],
  ["Fest Alt Strobe", 1 / 2]
];

/**
 * A random show over a song: one region per phrase; calm ones breathe with a
 * brightness curve, builds speed up in steps (a period staircase), drops play a
 * beat-synced look.
 */
function show(seed: number) {
  const random = rng(seed);
  const bpm = 100 + Math.round(random() * 80);
  const beatMs = 60000 / bpm;
  const s = structure([
    [64, "calm"],
    [32, "build"],
    [64, "drop"],
    [64, "calm"],
    [32, "build"],
    [64, "drop"],
    [32, "calm"]
  ]);
  const beats = s.kind.map((_, i) => 200 + i * beatMs);
  const durationMs = 200 + s.kind.length * beatMs;
  const regions: Region[] = [];
  for (let from = 0; from < s.kind.length; from += PHRASE_BEATS) {
    const to = Math.min(s.kind.length, from + PHRASE_BEATS);
    const kind = s.kind[from];
    const startMs = beats[from];
    const endMs = to < beats.length ? beats[to] : durationMs;
    const lengthMs = endMs - startMs;
    const [name, period] =
      kind === "drop"
        ? DROP_LOOKS[Math.floor(random() * DROP_LOOKS.length)]
        : kind === "build"
          ? ["Fest Comet", 4]
          : ["Beat Breathe", 4];
    const automation: Region["automation"] =
      kind === "build"
        ? {
            // speed doubling every 4 beats: 4, 2, 1, 1/2 beats a cycle
            period: [0, 1, 2, 3].map((n) => ({ t: n * 4 * beatMs, v: 2 - n, bend: 0 })),
            bri: [
              { t: 0, v: 100, bend: 0.3 },
              { t: lengthMs, v: 255, bend: 0 }
            ]
          }
        : kind === "calm"
          ? {
              bri: [
                { t: 0, v: 80 + Math.round(random() * 100), bend: 0 },
                { t: lengthMs, v: 255, bend: 0 }
              ]
            }
          : undefined;
    regions.push({
      id: `r${from}`,
      songId: `s${seed}`,
      label: `${kind} ${from}`,
      startMs,
      endMs,
      deviceId: "dev",
      segId: 0,
      allStrips: true,
      effect: {
        ...DEFAULT_WLED_EFFECT,
        fx: EFFECTS.indexOf(name),
        clock: true,
        period,
        phase: 0,
        col: [
          [255, 0, 80],
          [0, 0, 0],
          [0, 0, 0]
        ]
      },
      automation
    });
  }
  return { input: { durationMs }, regions, beats, beatMs, bpm, random };
}

/** Resizes a region like the waveform: new times, extended or cut curves, fitted period, bars. */
function resize(r: Region, startMs: number, endMs: number, beats: number[], bpm: number): Region {
  const next: Region = { ...r, startMs, endMs };
  if (r.automation) next.automation = fitAutomation(r.automation, r, next, 60000 / bpm);
  next.effect = fitPeriod(next.effect, endMs - startMs, bpm);
  next.effect = alignToBars(next.effect, startMs, beats, beats[0]);
  return next;
}

describe("resizing regions", () => {
  it("keeps every region saveable, its curves inside and its speed steps on beats", () => {
    const problems: string[] = [];
    for (let seed = 1; seed <= 30; seed++) {
      const { regions, beats, beatMs, bpm, random } = show(seed);
      for (const r of regions) {
        // snap like the waveform: new edges on beats, at least a beat long
        const snap = (ms: number) =>
          beats.reduce((b, x) => (Math.abs(x - ms) < Math.abs(b - ms) ? x : b));
        const start = snap(r.startMs + (random() - 0.5) * 8 * beatMs);
        const end = Math.max(start + beatMs, snap(r.endMs + (random() - 0.5) * 16 * beatMs));
        const next = resize(r, start, end, beats, bpm);
        const where = `seed ${seed} ${r.label}`;
        const parsed = RegionInputSchema.safeParse(next);
        if (!parsed.success)
          problems.push(`${where}: not saveable ${parsed.error.issues[0].path.join(".")}`);
        const len = next.endMs - next.startMs;
        for (const [param, keys] of Object.entries(next.automation ?? {})) {
          for (const k of keys!) {
            if (k.t < 0 || k.t > len + 0.5)
              problems.push(`${where}: ${param} point at ${k.t} of ${len}`);
            if (
              isSteppedParam(param as never) &&
              Math.abs(k.t / beatMs - Math.round(k.t / beatMs)) > 1e-6 &&
              k.t < len - 0.5
            )
              problems.push(
                `${where}: speed step off the beat (${(k.t / beatMs).toFixed(3)} beats)`
              );
          }
        }
        if (next.effect.phase !== undefined && !(next.effect.phase >= 0 && next.effect.phase < 1))
          problems.push(`${where}: phase ${next.effect.phase}`);
        // a resized staircase still ends on whole cycles at each step
        if (next.automation?.period && next.effect.period) {
          const pos = cyclePosition(next.effect, next.automation, beatMs, len);
          if (!Number.isFinite(pos)) problems.push(`${where}: cycle position ${pos}`);
        }
      }
    }
    expect(problems.slice(0, 10)).toEqual([]);
  });
});

describe("pasting copies into a show", () => {
  it("only ever lands on a free layer", () => {
    const problems: string[] = [];
    for (let seed = 1; seed <= 30; seed++) {
      const { regions, input, random } = show(seed);
      const byId = Object.fromEntries(regions.map((r) => [r.id, r]));
      // free some space: delete a few regions
      for (const r of regions) if (random() < 0.3) delete byId[r.id];
      for (let n = 0; n < 20; n++) {
        const source = regions[Math.floor(random() * regions.length)];
        const length = source.endMs - source.startMs;
        const copy = { ...source, id: `copy-${n}` };
        const start = Math.min(random() * input.durationMs, input.durationMs - length);
        const at = { ...copy, startMs: start, endMs: start + length };
        const layer = freeLayer(byId, at);
        if (layer === null) continue;
        const placed = { ...at, layer };
        if (placed.endMs > input.durationMs + 0.5)
          problems.push(`seed ${seed}: copy past the song end`);
        if (clashes(byId, placed)) {
          const hit = Object.values(byId).find(
            (r) =>
              r.id !== placed.id &&
              (r.layer ?? 0) === layer &&
              r.startMs < placed.endMs &&
              r.endMs > placed.startMs
          )!;
          problems.push(
            `seed ${seed}: copy ${placed.startMs}–${placed.endMs} on ${hit.label} ${hit.startMs}–${hit.endMs}`
          );
        }
        byId[placed.id] = placed;
      }
    }
    expect(problems.slice(0, 10)).toEqual([]);
  });
});
