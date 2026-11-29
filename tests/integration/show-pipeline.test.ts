import { LayerSegments } from "@backend/nest/features/led/layer-segments";
/**
 * Integration: synthetic songs through the whole show pipeline (audio → beat
 * features → structure → generated show → saved regions → scheduler → UDP
 * stream), checking what each step promises the next. Seeded random songs, so
 * failures are repeatable.
 */
import { LedService } from "@backend/nest/features/led/led.service";
import { PARAM_RANGE } from "@backend/nest/features/led/automation";
import { RegionInputSchema } from "@backend/nest/features/led/led.schemas";
import type { Region, Rgb } from "@backend/nest/features/led/led.types";
import { InMemoryTimelineRepository } from "@backend/nest/features/led/timeline.repository";
import { TransportService } from "@backend/nest/features/led/transport.service";
import type { WledClient } from "@backend/nest/features/led/wled.client";
import type { WledDiscovery } from "@backend/nest/features/led/wled.discovery";
import { encodeStatePacket, type StreamSegment } from "@backend/nest/features/led/wled.stream";
import { checkPlan } from "@backend/nest/features/show-director/show-director.service";
import { EFFECT_GUIDE, type SectionSummary } from "@backend/nest/features/show-director/show-plan";
import type { SongAnalysis } from "@backend/nest/features/song-analysis/song-analysis.service";
import { renderFest } from "@render/utils/fest-render";
import { describeSections, generateShow, type ShowInput } from "@render/utils/show-generator";
import {
  beatFeatures,
  detectStructure,
  type DrumSteps,
  type SectionKind,
  type StemBeats
} from "@render/utils/song-structure";
import { DEFAULT_WLED_EFFECT } from "@render/utils/wled-fxdata";
import { isClockEffect } from "@render/utils/wled-timing";
import { performance } from "perf_hooks";
import { describe, expect, it, vi } from "vitest";

/** The device's effect list as the app sees it: stock effects, Fest and Beat effects. */
const FEST = [
  "Fest Strobe",
  "Fest Step Chase",
  "Fest Bump",
  "Fest Gate",
  "Fest Alt Strobe",
  "Fest Center Burst",
  "Fest Fill Up",
  "Fest Glitter",
  "Fest Color Step",
  "Fest Scanner",
  "Fest Shutter",
  "Fest Pulse Wave",
  "Fest Random Zones",
  "Fest Ramp",
  "Fest Laser",
  "Fest Comet",
  "Fest Rainbow Strobe",
  "Fest Color Blocks",
  "Fest Twinkle",
  "Fest Ripple",
  "Fest Stack Strobe",
  "Fest Odd Even",
  "Fest Meteor",
  "Fest Bounce",
  "Fest Sinelon",
  "Fest Phaser",
  "Fest Bars",
  "Fest Waves",
  "Fest Noise",
  "Fest Fire",
  "Fest Heartbeat",
  "Fest Lightning",
  "Fest Meter"
];
const BEAT = [
  "Beat Breathe",
  "Beat Fade",
  "Beat Running",
  "Beat Scan Dual",
  "Beat Scan",
  "Beat Wipe"
];
const EFFECTS = ["Solid", "Blink", "Breathe", ...FEST, ...BEAT];
const PALETTES = [
  "Default",
  "* Random Cycle",
  "* Color 1",
  "* Colors 1&2",
  "* Color Gradient",
  "* Colors Only",
  "Party"
];

/** Small seeded random generator (mulberry32). */
function rng(seed: number) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Section {
  kind: "intro" | "build" | "drop" | "break" | "outro";
  bars: number;
}

/** A synthetic EDM song: its sections, audio, stems and drum steps. */
function synthSong(seed: number) {
  const random = rng(seed);
  const pick = <T>(xs: T[]) => xs[Math.floor(random() * xs.length)];
  const variant = seed % 10;
  const bpm = variant === 7 ? 70 : variant === 8 ? 180 : 90 + Math.round(random() * 90);
  // variants: 5 starts with the drop, 6 has no drop, 9 is very short
  const sections: Section[] =
    variant === 5 ? [] : [{ kind: "intro", bars: variant === 9 ? 1 : pick([8, 16, 32]) }];
  const drops = variant === 6 ? 0 : variant === 9 ? 1 : 1 + Math.floor(random() * 3);
  for (let d = 0; d < drops; d++) {
    if (random() < 0.85 && !(variant === 5 && d === 0))
      sections.push({ kind: "build", bars: variant === 9 ? 2 : pick([4, 8, 16]) });
    sections.push({ kind: "drop", bars: variant === 9 ? 4 : pick([8, 16, 32]) });
    if (d < drops - 1) sections.push({ kind: "break", bars: pick([8, 16]) });
  }
  sections.push({ kind: "outro", bars: variant === 9 ? 1 : pick([4, 8, 16]) });

  const rate = 8000;
  const beatMs = 60000 / bpm;
  const lead = Math.floor(random() * 4); // beats before the first downbeat
  const totalBeats = lead + sections.reduce((n, s) => n + s.bars * 4, 0);
  const startOffsetMs = Math.round(random() * 300);
  const beats = Array.from({ length: totalBeats }, (_, i) => startOffsetMs + i * beatMs);
  const samples = new Float32Array(Math.ceil(((beats[totalBeats - 1] + beatMs) / 1000) * rate));
  const kind: SectionKind[] = [];
  const lanes = {
    kick: [] as number[],
    snare: [] as number[],
    hat: [] as number[],
    bass: [] as number[],
    other: [] as number[],
    vocals: [] as number[]
  };
  const level = { intro: 0.25, build: 0.4, drop: 0.8, break: 0.2, outro: 0.25 };
  let beat = 0;
  const addBeat = (s: Section["kind"], progress: number) => {
    const from = Math.floor((beats[beat] / 1000) * rate);
    const to = Math.min(samples.length, Math.floor(((beats[beat] + beatMs) / 1000) * rate));
    const amp = s === "build" ? level.build * (0.6 + progress) : level[s];
    for (let i = from; i < to; i++) {
      const t = (i - from) / rate;
      let v = 0.3 * amp * Math.sin(2 * Math.PI * 440 * t); // pad
      if (s === "drop") v += amp * Math.sin(2 * Math.PI * 55 * t) * Math.exp(-t * 8); // kick + bass
      if (s === "build") v += amp * (random() * 2 - 1) * progress * 0.5; // riser noise
      samples[i] = v;
    }
    kind.push(s === "drop" ? "drop" : s === "build" ? "build" : "calm");
    lanes.kick.push(s === "drop" ? 0.9 : 0.05);
    lanes.snare.push(s === "build" ? 0.3 + 0.6 * progress : s === "drop" ? 0.7 : 0.05);
    lanes.hat.push(s === "build" ? 0.5 : s === "drop" ? 0.6 : 0.1);
    lanes.bass.push(s === "drop" ? 0.9 : s === "build" ? 0.1 : 0.4);
    lanes.other.push(0.5);
    lanes.vocals.push(s === "break" || s === "intro" ? 0.7 : 0.2);
    beat++;
  };
  for (let i = 0; i < lead; i++) addBeat("intro", 0);
  for (const s of sections) {
    for (let b = 0; b < s.bars * 4; b++) addBeat(s.kind, b / (s.bars * 4));
  }
  const steps: DrumSteps = { kick: [], snare: [] };
  kind.forEach((k) => {
    for (let s = 0; s < 4; s++) {
      steps.kick.push(k === "drop" && s === 0 ? 0.6 : 0);
      steps.snare.push(k === "drop" && s === 2 ? 0.5 : 0);
    }
  });
  return {
    bpm,
    beats,
    firstBar: lead,
    durationMs: (samples.length / rate) * 1000,
    samples,
    rate,
    stems: lanes as StemBeats,
    steps,
    truth: kind
  };
}

const analysisOf = (random: () => number): SongAnalysis | null =>
  random() < 0.25
    ? null
    : {
        tempo: 128,
        key: ["A", "C#", "Eb", "G", null][Math.floor(random() * 5)],
        scale: random() < 0.5 ? "minor" : "major",
        moods: ["electronic"],
        energyRank: random(),
        featureRanks: {
          danceable: random(),
          aggressive: random(),
          happy: random(),
          party: random(),
          relaxed: random(),
          sad: random()
        }
      };

/** A director answer made of random (sometimes bad) choices, run through checkPlan like the real one. */
function randomPlan(random: () => number, sections: SectionSummary[]) {
  const names = EFFECT_GUIDE.map((e) => e.name);
  const hex = () =>
    "#" +
    Math.floor(random() * 0xffffff)
      .toString(16)
      .padStart(6, "0");
  const answer = {
    reason: "test",
    style: random() < 0.5 ? "hard" : "bright",
    main: hex(),
    accent: hex(),
    sections: sections
      .filter((s) => s.kind !== "build")
      .map((s) => ({
        index: s.index,
        speed: [0.5, 1, 2][Math.floor(random() * 3)],
        looks: Array.from({ length: 1 + Math.floor(random() * 3) }, () => ({
          effect: names[Math.floor(random() * names.length)],
          params: {
            ix: Math.floor(random() * 300),
            c1: Math.floor(random() * 256),
            c3: Math.floor(random() * 40)
          },
          options: { o2: random() < 0.5 },
          curves: [
            {
              param: ["bri", "ix", "c1", "c3"][Math.floor(random() * 4)],
              points: [
                { at: random(), v: Math.floor(random() * 300), bend: random() * 2 - 1 },
                { at: random(), v: Math.floor(random() * 300), bend: random() * 2 - 1 }
              ]
            }
          ]
        }))
      }))
  };
  const controls = Object.fromEntries(
    names.map((n) => [
      n,
      {
        sliders: [
          { key: "ix" as const, label: "a" },
          { key: "c1" as const, label: "b" },
          { key: "c3" as const, label: "c" }
        ],
        options: [{ key: "o2" as const, label: "d" }]
      }
    ])
  );
  return checkPlan(
    answer,
    sections.filter((s) => s.kind !== "build"),
    EFFECT_GUIDE.filter((e) => e.use === "calm").map((e) => e.name),
    EFFECT_GUIDE.filter((e) => e.use === "drop").map((e) => e.name),
    controls
  );
}

/** Every promise a generated show makes to the editor, the store and the device. */
function checkShow(regions: Region[], input: ShowInput) {
  const problems: string[] = [];
  const sorted = [...regions].sort((a, b) => a.startMs - b.startMs);
  const colors = new Set<string>();
  sorted.forEach((r, i) => {
    const where = `${r.label} @${Math.round(r.startMs)}`;
    const parsed = RegionInputSchema.safeParse(r);
    if (!parsed.success)
      problems.push(
        `${where}: not saveable: ${parsed.error.issues.map((x) => `${x.path.join(".")} ${x.message}`).join("; ")}`
      );
    if (!(r.endMs > r.startMs)) problems.push(`${where}: empty or reversed`);
    const beatMs = 60000 / input.bpm;
    if (r.endMs - r.startMs < beatMs * 0.9 && !r.label.endsWith("hit"))
      problems.push(`${where}: shorter than a beat (${Math.round(r.endMs - r.startMs)} ms)`);
    if (r.startMs < 0 || r.endMs > input.durationMs + 1)
      problems.push(`${where}: outside the song`);
    if (i && r.startMs < sorted[i - 1].endMs - 0.5)
      problems.push(`${where}: overlaps ${sorted[i - 1].label}`);
    const e = r.effect;
    if (e.fx < 0 || e.fx >= input.effects.length) problems.push(`${where}: unknown effect ${e.fx}`);
    const name = input.effects[e.fx];
    if (isClockEffect(name) && !(e.period && e.period > 0 && Number.isFinite(e.period)))
      problems.push(`${where}: clock effect ${name} without a period (${e.period})`);
    if (e.phase !== undefined && !(e.phase >= 0 && e.phase < 1))
      problems.push(`${where}: phase ${e.phase}`);
    for (const k of ["sx", "ix", "c1", "c2"] as const)
      if (!Number.isInteger(e[k]) || e[k] < 0 || e[k] > 255)
        problems.push(`${where}: ${k} = ${e[k]}`);
    if (!Number.isInteger(e.c3) || e.c3 < 0 || e.c3 > 31) problems.push(`${where}: c3 = ${e.c3}`);
    const lengthMs = r.endMs - r.startMs;
    for (const [param, keys] of Object.entries(r.automation ?? {})) {
      keys!.forEach((k, j) => {
        if (k.t < -0.5 || k.t > lengthMs + 0.5)
          problems.push(`${where}: ${param} point outside (${k.t} of ${lengthMs})`);
        if (j && k.t < keys![j - 1].t) problems.push(`${where}: ${param} points unsorted`);
        if (param === "period") {
          const v = k.v as number;
          if (!Number.isInteger(v) || v < PARAM_RANGE.period.min || v > PARAM_RANGE.period.max)
            problems.push(`${where}: period step ${v}`);
        }
      });
    }
    for (const c of e.col) {
      const key = (c as Rgb).join();
      if (key !== "0,0,0" && key !== "255,255,255") colors.add(key);
    }
  });
  if (colors.size > 2) problems.push(`${colors.size} colors: ${[...colors].join(" / ")}`);
  return problems;
}

const SONGS = 200;

/** 200 synthetic songs take several seconds per test. */
const SLOW_MS = 60_000;

describe("show pipeline (synthetic songs)", () => {
  it(
    "analyses songs into the right sections",
    () => {
      let wrong = 0;
      let total = 0;
      for (let seed = 1; seed <= SONGS; seed++) {
        const song = synthSong(seed);
        const features = beatFeatures([song.samples], song.rate, song.beats);
        const { kind } = detectStructure(features, song.firstBar, song.stems);
        // compare drops only (builds are judged by length rules, calm is the rest)
        kind.forEach((k, i) => {
          total++;
          if ((k === "drop") !== (song.truth[i] === "drop")) wrong++;
        });
      }
      // the edges may move by a bar or so; most of every drop must be found
      expect(wrong / total).toBeLessThan(0.08);
    },
    SLOW_MS
  );

  it(
    "generates shows that keep every promise, with and without stems, plans and covers",
    () => {
      const problems: string[] = [];
      for (let seed = 1; seed <= SONGS; seed++) {
        const song = synthSong(seed);
        const random = rng(seed * 7919);
        const withStems = random() < 0.7;
        const features = beatFeatures([song.samples], song.rate, song.beats);
        const structure = detectStructure(features, song.firstBar, withStems ? song.stems : null);
        if (withStems) structure.steps = song.steps;
        const sections = describeSections(structure, song.beats.length);
        const input: ShowInput = {
          songId: `song-${seed}`,
          deviceId: "dev",
          durationMs: song.durationMs,
          bpm: song.bpm,
          beatMs: song.beats,
          firstBar: song.firstBar,
          structure,
          effects: EFFECTS,
          fxdata: EFFECTS.map(() => ""),
          palettes: PALETTES,
          analysis: analysisOf(random),
          plan: random() < 0.5 ? randomPlan(random, sections) : null,
          coverColors:
            random() < 0.4
              ? [
                  [255, 40, 0],
                  [0, 200, 255]
                ]
              : null
        };
        const regions = generateShow(input);
        if (!regions.length) problems.push(`song ${seed}: no regions`);
        for (const p of checkShow(regions, input)) problems.push(`song ${seed}: ${p}`);
      }
      expect(problems.slice(0, 15)).toEqual([]);
    },
    SLOW_MS
  );
});

describe("generated show on the strip (scheduler + UDP stream)", () => {
  it("streams valid segment states for a whole song", () => {
    const song = synthSong(3);
    const features = beatFeatures([song.samples], song.rate, song.beats);
    const structure = detectStructure(features, song.firstBar, song.stems);
    structure.steps = song.steps;
    const timeline = new InMemoryTimelineRepository();
    const device = timeline.upsertDevice({
      name: "strip",
      host: "10.0.0.9",
      mac: null,
      latencyMs: 0,
      idle: "off",
      x: null,
      y: null,
      rotation: 0
    });
    const input: ShowInput = {
      songId: "s",
      deviceId: device.id,
      durationMs: song.durationMs,
      bpm: song.bpm,
      beatMs: song.beats,
      firstBar: song.firstBar,
      structure,
      effects: EFFECTS,
      fxdata: EFFECTS.map(() => ""),
      palettes: PALETTES,
      analysis: null
    };
    for (const r of generateShow(input)) timeline.upsertRegion(r);

    const packets: StreamSegment[][] = [];
    const problems: string[] = [];
    const wled = {
      onSegments: () => () => {},
      connect: () => {},
      canStream: () => true,
      streamSegments: (_host: string, segments: StreamSegment[]) => {
        packets.push(segments);
        encodeStatePacket(packets.length, false, segments);
        for (const s of segments) {
          if (!s.effect) continue;
          const e = s.effect;
          for (const k of ["sx", "ix", "c1", "c2", "c3", "bri"] as const) {
            const v = e[k] ?? 0;
            if (!Number.isFinite(v) || v < 0 || v > (k === "c3" ? 31 : 255))
              problems.push(`${k} = ${v}`);
          }
          if (s.clock && !(s.clock.periodMs > 0 && Number.isFinite(s.clock.position)))
            problems.push(`clock ${JSON.stringify(s.clock)}`);
        }
      },
      applySegment: () => problems.push("JSON apply while streaming"),
      updateSegment: () => problems.push("JSON update while streaming"),
      segmentOff: () => {},
      measuredDelayMs: () => 0,
      onLive: () => () => {},
      onCatalogChanged: () => () => {},
      setLive: () => {},
      setMuted: () => {},
      isMuted: () => false
    } as unknown as WledClient;
    const discovery = { onFound: () => () => {} } as unknown as WledDiscovery;

    let now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const transport = new TransportService();
    const led = new LedService(transport, timeline, wled, discovery, new LayerSegments(wled));
    led.loadSong("s", {
      startOffsetMs: song.beats[0],
      bpm: song.bpm,
      totalBeats: song.beats.length,
      beats: song.beats.map((offsetMs, i) => ({
        beatWithinBar: ((i - song.firstBar + 400) % 4) + 1,
        bpm: song.bpm,
        offsetMs
      })),
      encoderDelayMs: 0
    });
    led.play(0);
    const tick = (led as unknown as { tick: () => void }).tick.bind(led);
    for (let t = 0; t < song.durationMs; t += 25) {
      now += 25;
      vi.spyOn(Date, "now").mockReturnValue(now);
      tick();
    }
    led.stop();
    expect(packets.length).toBeGreaterThan(100);
    expect([...new Set(problems)].slice(0, 10)).toEqual([]);
  });
});

describe("effect rendering (every Fest effect, random settings)", () => {
  it("renders every effect for any settings and strip length without failing", () => {
    const random = rng(42);
    const problems: string[] = [];
    for (const name of FEST) {
      for (let n = 0; n < 60; n++) {
        const len = [0, 1, 2, 3, 17, 144][n % 6];
        const effect = {
          ...DEFAULT_WLED_EFFECT,
          ix: Math.floor(random() * 256),
          c1: Math.floor(random() * 256),
          c2: Math.floor(random() * 256),
          c3: Math.floor(random() * 32),
          o1: random() < 0.5,
          o2: random() < 0.5,
          o3: random() < 0.5,
          col: [
            [255, 0, 0],
            [0, 0, 0],
            [0, 0, 255]
          ] as [Rgb, Rgb, Rgb]
        };
        const cycle = Math.floor(random() * 2000) - 1000;
        try {
          const out = renderFest({
            name,
            effect,
            len,
            cycle,
            frac: random(),
            palette: null,
            newCycle: random() < 0.2
          });
          if (!out) problems.push(`${name}: no frame`);
          else if (out.length !== len * 3)
            problems.push(`${name}: ${out.length} bytes for ${len} px`);
        } catch (err) {
          problems.push(`${name} (len ${len}): ${(err as Error).message}`);
        }
      }
    }
    expect([...new Set(problems)].slice(0, 10)).toEqual([]);
  });
});

describe("director answers that are junk", () => {
  it("never throws, and keeps nothing it can't use", () => {
    const sections: SectionSummary[] = [
      {
        index: 0,
        kind: "calm",
        startBar: 1,
        bars: 16,
        energy: 0.3,
        bass: 0.3,
        breaks: 0,
        partEnergy: [0.3]
      },
      {
        index: 2,
        kind: "drop",
        startBar: 25,
        bars: 16,
        energy: 0.9,
        bass: 0.9,
        breaks: 0,
        partEnergy: [0.9]
      }
    ];
    const controls = {
      "Fest Scanner": { sliders: [{ key: "ix" as const, label: "x" }], options: [] }
    };
    const junk: unknown[] = [
      null,
      undefined,
      42,
      "text",
      [],
      {},
      { main: "#ff0000" },
      { main: "#ff0000", accent: "#00ff00", sections: "no" },
      { main: "#ff0000", accent: "#00ff00", sections: [null, 3, "x", {}] },
      { main: "#ff0000", accent: "#00ff00", sections: [{ index: 0, looks: "x", speed: 1 }] },
      {
        main: "#ff0000",
        accent: "#00ff00",
        sections: [{ index: 0, looks: [null, {}, { effect: 5 }], speed: "fast" }]
      },
      {
        main: "#ff0000",
        accent: "#00ff00",
        sections: [
          {
            index: 0,
            speed: 1,
            looks: [
              {
                effect: "Fest Scanner",
                params: null,
                options: "x",
                curves: [
                  null,
                  { param: "ix", points: "x" },
                  { param: "ix", points: [null, { at: "a", v: "b" }, {}] }
                ]
              }
            ]
          }
        ]
      },
      {
        main: "nothex",
        accent: "#zzzzzz",
        sections: [{ index: 0, looks: [{ effect: "Fest Scanner" }], speed: 1 }]
      },
      {
        main: 5,
        accent: [],
        reason: 7,
        sections: [{ index: 0, looks: [{ effect: "Fest Scanner" }], speed: 1 }]
      },
      {
        main: "#ff0000",
        accent: "#00ff00",
        reason: { x: 1 },
        sections: [
          {
            index: 0,
            speed: 1,
            looks: [{ effect: "Fest Scanner", curves: 5, params: "ix", options: 7 }]
          }
        ]
      },
      {
        main: "#ff0000",
        accent: "#00ff00",
        sections: [
          {
            index: 0,
            speed: 1,
            looks: [
              {
                effect: "Fest Scanner",
                curves: [
                  {
                    param: "ix",
                    points: [null, 4, { at: 0, v: 9, bend: 0 }, { at: 1, v: 20, bend: 0 }]
                  }
                ]
              }
            ]
          }
        ]
      }
    ];
    const failures: string[] = [];
    for (const answer of junk) {
      try {
        const plan = checkPlan(answer, sections, ["Fest Scanner"], ["Fest Laser"], controls);
        if (plan) {
          for (const s of plan.sections)
            for (const l of s.looks)
              for (const c of l.curves)
                for (const p of c.points)
                  if (![p.at, p.v, p.bend].every(Number.isFinite))
                    failures.push(`non-number point ${JSON.stringify(p)}`);
          if (plan.colors && plan.colors.flat().some((v) => !Number.isFinite(v)))
            failures.push(`bad colors ${JSON.stringify(plan.colors)}`);
        }
      } catch (err) {
        failures.push(`${JSON.stringify(answer)?.slice(0, 80)}: threw ${(err as Error).message}`);
      }
    }
    expect(failures).toEqual([]);
  });
});

describe("generated show on a strip without the stream (JSON commands)", () => {
  it("applies and updates valid segment states for a whole song", () => {
    const song = synthSong(4);
    const features = beatFeatures([song.samples], song.rate, song.beats);
    const structure = detectStructure(features, song.firstBar, song.stems);
    structure.steps = song.steps;
    const timeline = new InMemoryTimelineRepository();
    const device = timeline.upsertDevice({
      name: "old strip",
      host: "10.0.0.8",
      mac: null,
      latencyMs: 0,
      idle: "off",
      x: null,
      y: null,
      rotation: 0
    });
    const regions = generateShow({
      songId: "s",
      deviceId: device.id,
      durationMs: song.durationMs,
      bpm: song.bpm,
      beatMs: song.beats,
      firstBar: song.firstBar,
      structure,
      effects: EFFECTS,
      fxdata: EFFECTS.map(() => ""),
      palettes: PALETTES,
      analysis: null
    });
    for (const r of regions) timeline.upsertRegion(r);

    const problems: string[] = [];
    let applied = 0;
    const checkFields = (where: string, f: Record<string, unknown>) => {
      for (const k of ["sx", "ix", "c1", "c2", "c3", "bri"]) {
        const v = f[k];
        if (v === undefined) continue;
        if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > (k === "c3" ? 31 : 255))
          problems.push(`${where} ${k} = ${String(v)}`);
      }
    };
    const wled = {
      onSegments: () => () => {},
      connect: () => {},
      canStream: () => false,
      streamSegments: () => problems.push("stream to a device without it"),
      applySegment: (
        _d: unknown,
        segId: number,
        effect: Record<string, unknown>,
        opts: { clock?: { periodMs: number; startMs?: number } }
      ) => {
        applied++;
        if (segId !== 0) problems.push(`segment ${segId}`);
        checkFields("apply", effect);
        if (opts.clock && !(opts.clock.periodMs > 0 && Number.isFinite(opts.clock.startMs ?? 0)))
          problems.push(`apply clock ${JSON.stringify(opts.clock)}`);
      },
      updateSegment: (
        _d: unknown,
        _segId: number,
        fields: Record<string, unknown>,
        periodMs?: number
      ) => {
        checkFields("update", fields);
        if (periodMs !== undefined && !(periodMs > 0)) problems.push(`update period ${periodMs}`);
      },
      segmentOff: () => {},
      measuredDelayMs: () => null,
      onLive: () => () => {},
      onCatalogChanged: () => () => {},
      setLive: () => {},
      setMuted: () => {},
      isMuted: () => false
    } as unknown as WledClient;
    const discovery = { onFound: () => () => {} } as unknown as WledDiscovery;

    let now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const led = new LedService(
      new TransportService(),
      timeline,
      wled,
      discovery,
      new LayerSegments(wled)
    );
    led.loadSong("s", {
      startOffsetMs: song.beats[0],
      bpm: song.bpm,
      totalBeats: song.beats.length,
      beats: song.beats.map((offsetMs, i) => ({
        beatWithinBar: ((i - song.firstBar + 400) % 4) + 1,
        bpm: song.bpm,
        offsetMs
      })),
      encoderDelayMs: 0
    });
    led.play(0);
    const tick = (led as unknown as { tick: () => void }).tick.bind(led);
    for (let t = 0; t < song.durationMs; t += 25) {
      now += 25;
      vi.spyOn(Date, "now").mockReturnValue(now);
      tick();
    }
    led.stop();
    // every region is applied once when it starts
    expect(applied).toBe(regions.length);
    expect([...new Set(problems)].slice(0, 10)).toEqual([]);
  });
});
