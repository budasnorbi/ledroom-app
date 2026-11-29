import type { Rgb } from "@backend/nest/features/led/led.types";
import type { SongAnalysis } from "@backend/nest/features/song-analysis/song-analysis.service";
import {
  buildSteps,
  describeSections,
  favoredTwice,
  generateShow,
  ShowInput,
  songColors
} from "@render/utils/show-generator";
import type { SectionKind, SongStructure } from "@render/utils/song-structure";
import { describe, expect, it } from "vitest";

const EFFECTS = [
  "Solid",
  "Fest Strobe",
  "Fest Alt Strobe",
  "Fest Gate",
  "Fest Random Zones",
  "Fest Bump",
  "Fest Center Burst",
  "Fest Color Step",
  "Fest Pulse Wave",
  "Beat Breathe",
  "Fest Step Chase",
  "Fest Scanner",
  "Fest Fill Up",
  "Fest Glitter",
  "Fest Ramp",
  "Beat Fade",
  "Fest Comet",
  "Fest Color Blocks",
  "Fest Laser"
];

const BPM = 128;
const BEAT_MS = 60000 / BPM;

/** Structure from runs: [beats, kind, energy, bass]. */
function structure(...parts: [number, SectionKind, number, number][]): SongStructure {
  const s: SongStructure = { loud: [], bass: [], energy: [], kind: [], gap: [], boundaries: [0] };
  for (const [n, kind, e, b] of parts) {
    for (let i = 0; i < n; i++) {
      s.kind.push(kind);
      s.energy.push(e);
      s.loud.push(e);
      s.bass.push(b);
      s.gap.push(false);
    }
    s.boundaries.push(s.kind.length);
  }
  return s;
}

// intro 64 · build 32 · drop 64 (louder second half) · outro 32
const song = () =>
  structure(
    [64, "calm", 0.3, 0.3],
    [32, "build", 0.6, 0.2],
    [32, "drop", 0.8, 0.9],
    [32, "drop", 1, 1],
    [32, "calm", 0.3, 0.3]
  );

const input = (s = song(), analysis: SongAnalysis | null = null): ShowInput => ({
  songId: "song-1",
  deviceId: "d1",
  durationMs: s.kind.length * BEAT_MS,
  bpm: BPM,
  beatMs: s.kind.map((_, i) => i * BEAT_MS),
  firstBar: 0,
  structure: s,
  effects: EFFECTS,
  fxdata: EFFECTS.map(() => ""),
  palettes: [
    "Default",
    "* Random Cycle",
    "* Color 1",
    "* Colors 1&2",
    "* Color Gradient",
    "* Colors Only"
  ],
  analysis
});

const analysis = (aggressive: number, happy: number): SongAnalysis => ({
  tempo: 128,
  key: "A",
  scale: "minor",
  moods: [],
  energyRank: 0.8,
  featureRanks: { danceable: 0.5, aggressive, happy, party: happy, relaxed: 0.2, sad: 0.2 }
});

const at = (beat: number) => beat * BEAT_MS;
const named = (label: string) => generateShow(input()).find((r) => r.label === label)!;

describe("generateShow", () => {
  it("covers the song region after region", () => {
    const regions = generateShow(input());
    expect(regions[0].startMs).toBe(0);
    for (let i = 1; i < regions.length; i++)
      expect(regions[i].startMs).toBeCloseTo(regions[i - 1].endMs);
    expect(regions.at(-1)!.endMs).toBeCloseTo(at(192));
    expect(regions.every((r) => r.allStrips && r.segId === 0)).toBe(true);
  });

  it("builds up: comets speeding up, 16 beats of speeding strobe, a fast last bar", () => {
    const build = named("Build");
    expect(build.startMs).toBeCloseTo(at(64));
    expect(EFFECTS[build.effect.fx]).toBe("Fest Comet");
    expect(build.effect.o2).toBe(true); // mirrored: comets meet in the middle
    // 12 beats: 1 bar per cycle, then 1/2 bar, then 1 beat (log2 beats 2, 1, 0)
    expect(build.automation?.period?.map((k) => k.v)).toEqual([2, 1, 0]);
    const riser = named("Riser");
    expect([riser.startMs, riser.endMs]).toEqual([at(76), at(92)]);
    expect(riser.automation?.period?.at(-1)?.v).toBe(-4);
    const last = named("Last bar");
    expect([last.startMs, last.endMs]).toEqual([at(92), at(96)]);
    expect(last.effect.fx).not.toBe(riser.effect.fx);
    expect(last.effect.period).toBeLessThanOrEqual(1 / 8);
  });

  it("keeps calm parts on the beat: musical speeds, no speed curve", () => {
    const s = song();
    for (let i = 32; i < 64; i++) s.energy[i] = 0.9;
    const calm = generateShow(input(s)).filter(
      (r) => !r.label.startsWith("Drop") && ["Intro", "Outro"].includes(r.label)
    );
    for (const r of calm) {
      expect(r.automation?.period).toBeUndefined();
      expect(Number.isInteger(Math.log2(r.effect.period!))).toBe(true);
    }
  });

  it("hits the drop with one beat in the song's color", () => {
    const hit = named("Drop 1 hit");
    expect([hit.startMs, hit.endMs]).toEqual([at(96), at(97)]);
    expect(EFFECTS[hit.effect.fx]).toBe("Solid");
    expect(hit.effect.col[0]).toEqual(named("Intro").effect.col[0]);
  });

  it("splits a drop into 8-bar parts taking turns between two looks", () => {
    const drop = generateShow(input()).filter(
      (r) => r.label.startsWith("Drop 1") && !r.label.endsWith("hit")
    );
    expect(drop.map((r) => [r.startMs, r.endMs])).toEqual([
      [at(97), at(128)],
      [at(128), at(160)]
    ]);
    expect(drop[1].effect.fx).not.toBe(drop[0].effect.fx);
  });

  it("repeats the first half's looks in the second half", () => {
    const s = structure(
      [64, "calm", 0.3, 0.3],
      [32, "build", 0.6, 0.2],
      [64, "drop", 1, 1],
      [64, "calm", 0.3, 0.3],
      [32, "build", 0.6, 0.2],
      [64, "drop", 1, 1],
      [32, "calm", 0.3, 0.3]
    );
    const regions = generateShow(input(s));
    const fx = (label: string) => regions.find((r) => r.label === label)!.effect.fx;
    expect(fx("Drop 2")).toBe(fx("Drop 1"));
    expect(fx("Break")).toBe(fx("Intro"));
  });

  it("keeps drop effects on the bars after the hit and after breaks", () => {
    const s = song();
    s.gap[110] = true;
    for (const r of generateShow(input(s))) {
      if (!r.effect.clock || r.effect.periodFit || r.automation?.period) continue;
      const beat = Math.round(r.startMs / BEAT_MS);
      const cycles = beat / r.effect.period! - (r.effect.phase ?? 0);
      // the region's cycle count at its start is whole: cycle 0 began on a bar line
      expect(Math.abs(cycles - Math.round(cycles)), r.label).toBeLessThan(1e-6);
    }
  });

  it("cuts breaks out of a drop", () => {
    const s = song();
    s.gap[110] = true;
    const labels = generateShow(input(s)).map((r) => r.label);
    expect(labels).toContain("Break");
    const brk = generateShow(input(s)).find((r) => r.label === "Break")!;
    expect([brk.startMs, brk.endMs]).toEqual([at(110), at(111)]);
    expect(EFFECTS[brk.effect.fx]).toBe("Fest Color Step");
  });

  it("lets calm parts follow the energy", () => {
    const s = song();
    for (let i = 32; i < 64; i++) s.energy[i] = 0.9;
    const intro = generateShow(input(s)).find((r) => r.label === "Intro")!;
    const bri = intro.automation!.bri!;
    expect(bri[0].v).toBeLessThan(bri.at(-1)!.v as number);
  });

  it("picks hard drops for aggressive songs and bright ones for happy songs", () => {
    const dropFx = (a: SongAnalysis) =>
      generateShow(input(song(), a))
        .filter((r) => r.label.startsWith("Drop") && !r.label.endsWith("hit"))
        .map((r) => EFFECTS[r.effect.fx]);
    const hard = [
      "Fest Gate",
      "Fest Laser",
      "Fest Shutter",
      "Fest Odd Even",
      "Fest Step Chase",
      "Fest Random Zones",
      "Fest Alt Strobe",
      "Fest Stack Strobe",
      "Fest Strobe"
    ];
    const bright = [
      "Fest Color Step",
      "Fest Color Blocks",
      "Fest Pulse Wave",
      "Fest Comet",
      "Fest Bump",
      "Fest Center Burst",
      "Fest Random Zones",
      "Fest Strobe"
    ];
    expect(dropFx(analysis(0.9, 0.1)).every((n) => hard.includes(n))).toBe(true);
    expect(dropFx(analysis(0.1, 0.9)).every((n) => bright.includes(n))).toBe(true);
  });

  it("uses at most two colors besides black and white", () => {
    const s = song();
    s.gap[110] = true;
    for (const a of [analysis(0.9, 0.1), analysis(0.1, 0.9), null]) {
      const colors = new Set<string>();
      for (const r of generateShow(input(s, a))) {
        for (const c of r.effect.col) {
          const k = c.join();
          if (k !== "0,0,0" && k !== "255,255,255") colors.add(k);
        }
        // palette effects only get the "colors only" palette
        if (["Fest Color Step", "Fest Color Blocks"].includes(EFFECTS[r.effect.fx]))
          expect(r.effect.pal).toBe(5);
      }
      expect(colors.size).toBeLessThanOrEqual(2);
    }
  });

  it("follows the director's plan: colors, speed and looks per section", () => {
    const sections = describeSections(song());
    expect(sections.map((s) => s.kind)).toEqual(["calm", "build", "drop", "calm"]);
    const regions = generateShow({
      ...input(),
      plan: {
        colors: [
          [255, 0, 51],
          [0, 200, 255]
        ],
        hard: true,
        reason: "",
        sections: [
          {
            index: 0,
            looks: [
              {
                effect: "Fest Glitter",
                params: { ix: 90 },
                options: {},
                curves: [
                  {
                    param: "bri",
                    points: [
                      { at: 0, v: 60, bend: 0 },
                      { at: 1, v: 200, bend: 0.4 }
                    ]
                  }
                ]
              }
            ],
            speed: 2
          },
          {
            index: 2,
            looks: [
              { effect: "Fest Laser", params: {}, options: { o2: true }, curves: [] },
              { effect: "Fest Strobe", params: {}, options: {}, curves: [] }
            ],
            speed: 1
          }
        ]
      }
    });
    const intro = regions.find((r) => r.label === "Intro")!;
    expect(EFFECTS[intro.effect.fx]).toBe("Fest Glitter");
    expect(intro.effect.period).toBe(0.5); // Glitter's 1 beat at double speed
    expect(intro.effect.col[0]).toEqual([255, 0, 0]); // the plan's red, LED-clean
    expect(intro.effect.ix).toBe(90);
    // the director's brightness curve, stretched over the region, replaces the energy one
    expect(intro.automation?.bri).toEqual([
      { t: 0, v: 60, bend: 0 },
      { t: intro.endMs - intro.startMs, v: 200, bend: 0.4 }
    ]);
    expect(regions.find((r) => r.label === "Drop 1")!.effect.o2).toBe(true);
    expect(EFFECTS[regions.find((r) => r.label === "Drop 1")!.effect.fx]).toBe("Fest Laser");
    // the planned looks take turns every 8 bars
    expect(EFFECTS[regions.find((r) => r.label === "Drop 1 · 2")!.effect.fx]).toBe("Fest Strobe");
  });

  it("takes the cover's colors over the director's and the rules'", () => {
    const cover: [Rgb, Rgb] = [
      [0, 120, 255],
      [255, 140, 0]
    ];
    const regions = generateShow({
      ...input(),
      coverColors: cover,
      plan: {
        colors: [
          [255, 0, 51],
          [0, 200, 255]
        ],
        hard: true,
        reason: "",
        sections: []
      }
    });
    // the cover's blue, snapped to an LED-clean hue (song-palette.ts)
    expect(regions.find((r) => r.label === "Intro")!.effect.col[0]).toEqual([0, 170, 255]);
    expect(regions.find((r) => r.label === "Drop 1 hit")!.effect.col[0]).toEqual([0, 170, 255]);
  });

  it("takes the colors the user picked as they are, over the cover's", () => {
    const picked: [Rgb, Rgb] = [
      [12, 34, 56],
      [200, 100, 0]
    ];
    const regions = generateShow({
      ...input(),
      coverColors: [
        [0, 120, 255],
        [255, 140, 0]
      ],
      songPalette: picked
    });
    expect(regions.find((r) => r.label === "Intro")!.effect.col[0]).toEqual([12, 34, 56]);
  });

  it("flashes a Gate on the drop's own drum rhythm (Kick Flash)", () => {
    const s = song();
    // a four-on-the-floor kick (steps 0, 4, 8, 12) and a clap on 4 and 12 in every bar
    const steps = s.kind.length * 4;
    s.steps = { kick: new Array(steps).fill(0), snare: new Array(steps).fill(0) };
    for (let i = 0; i < steps; i++) {
      if (i % 4 === 0) s.steps.kick[i] = 0.5;
      if (i % 16 === 4 || i % 16 === 12) s.steps.snare[i] = 0.6;
    }
    const regions = generateShow({ ...input(s), effects: [...EFFECTS, "Fest Meter"] });
    const gates = regions.filter(
      (r) => r.label.startsWith("Drop") && EFFECTS[r.effect.fx] === "Fest Gate"
    );
    expect(gates.length).toBeGreaterThan(0);
    for (const g of gates) {
      // the pattern turned to the region's start: bits 0, 4, 8, 12 (every quarter)
      const beat = Math.round(g.startMs / BEAT_MS);
      const offset = (beat % 4) * 4;
      const pattern = g.effect.c1 | (g.effect.c2 << 8);
      const back = ((pattern << offset) | (pattern >>> (16 - offset))) & 0xffff;
      expect(back).toBe(0b0001000100010001);
      expect(g.effect.c3).toBe(16);
      expect(g.effect.period).toBe(1 / 4);
    }
  });

  it("lets a level meter follow a strong vocal in calm parts (Stem Meter)", () => {
    const s = song();
    const zeros = () => new Array(s.kind.length).fill(0);
    s.stems = {
      kick: zeros(),
      snare: zeros(),
      hat: zeros(),
      bass: zeros(),
      other: zeros(),
      vocals: zeros()
    };
    for (let i = 0; i < 64; i++) s.stems.vocals[i] = i < 32 ? 0.6 : 0.9;
    const regions = generateShow({ ...input(s), effects: [...EFFECTS, "Fest Meter"] });
    const intro = regions.find((r) => r.label === "Intro")!;
    expect([...EFFECTS, "Fest Meter"][intro.effect.fx]).toBe("Fest Meter");
    const ix = intro.automation!.ix!;
    expect(ix[0].v as number).toBeLessThan(ix[ix.length - 1].v as number);
  });

  it("is the same show every time for the same song", () => {
    const strip = (rs: ReturnType<typeof generateShow>) => rs.map(({ id: _id, ...r }) => r);
    expect(strip(generateShow(input()))).toEqual(strip(generateShow(input())));
  });

  it("gives nothing without a beat grid", () => {
    expect(generateShow({ ...input(), beatMs: [] })).toEqual([]);
  });
});

describe("songColors", () => {
  it("uses reds for hard songs and blues for calm ones", () => {
    const [hard] = songColors(analysis(0.95, 0.05), () => 0);
    expect(hard[0]).toBe(255);
    const calm: SongAnalysis = {
      ...analysis(0.1, 0.1),
      energyRank: 0.1,
      featureRanks: { ...analysis(0.1, 0.1).featureRanks, relaxed: 0.9, sad: 0.9 }
    };
    const [blue] = songColors(calm, () => 0);
    expect(blue[2]).toBe(255);
    expect(blue[0]).toBeLessThan(200);
  });
});

describe("buildSteps", () => {
  it("doubles the speed in whole cycles", () => {
    for (const beats of [8, 12, 28, 44, 60]) {
      const steps = buildSteps(beats);
      steps.forEach((step, i) => {
        const end = steps[i + 1]?.from ?? beats;
        expect((end - step.from) % step.period, `${beats} beats`).toBe(0);
      });
      expect(steps.map((s) => s.period)).toEqual(
        [...steps.map((s) => s.period)].sort((a, b) => b - a)
      );
    }
  });
});

describe("the user's taste", () => {
  const names = (regions: ReturnType<typeof generateShow>) =>
    new Set(regions.map((r) => EFFECTS[r.effect.fx]));
  /** A long song: many calm and drop parts, so the look pools come round. */
  const long = () =>
    structure(
      [128, "calm", 0.3, 0.3],
      [32, "build", 0.6, 0.2],
      [128, "drop", 0.9, 0.9],
      [128, "calm", 0.6, 0.3],
      [32, "build", 0.6, 0.2],
      [128, "drop", 0.9, 0.9],
      [64, "calm", 0.3, 0.3]
    );

  it("never generates a banned effect outside the build-up", () => {
    const all = generateShow(input(long()));
    // the build-up's looks and the drop's hit (Solid) are the DJ's fixed rules
    const fixed = ["Fest Comet", "Fest Strobe", "Fest Random Zones", "Solid"];
    const used = [...names(all)].filter((n) => !fixed.includes(n));
    const banned = used.slice(0, 3);
    const regions = generateShow({ ...input(long()), taste: { favorites: [], bans: banned } });
    for (const r of regions)
      if (!/Build|Riser|Last bar/.test(r.label))
        expect(banned, r.label).not.toContain(EFFECTS[r.effect.fx]);
    expect(regions.length).toBeGreaterThan(5);
  });

  it("gives breaks another look when Color Step is banned", () => {
    const s = song();
    s.gap[110] = true;
    const brk = generateShow({
      ...input(s),
      taste: { favorites: [], bans: ["Fest Color Step"] }
    }).find((r) => r.label === "Break")!;
    expect(EFFECTS[brk.effect.fx]).toBe("Fest Glitter");
  });

  it("uses favorites more often", () => {
    const count = (favorites: string[]) =>
      generateShow({ ...input(long()), taste: { favorites, bans: [] } }).filter(
        (r) => EFFECTS[r.effect.fx] === "Fest Scanner"
      ).length;
    expect(count(["Fest Scanner"])).toBeGreaterThanOrEqual(count([]));
  });
});

describe("learned from edits", () => {
  const long = () =>
    structure(
      [128, "calm", 0.6, 0.3],
      [32, "build", 0.6, 0.2],
      [128, "drop", 0.9, 0.9],
      [128, "calm", 0.6, 0.3]
    );
  const calmLooks = (learned?: Parameters<typeof generateShow>[0]["learned"]) =>
    generateShow({ ...input(long()), learned }).map((r) => EFFECTS[r.effect.fx]);

  it("leaves out calm looks the user kept replacing", () => {
    // the look of the song's first calm part
    const intro = generateShow(input(long())).find((r) => r.label.startsWith("Intro"))!;
    const victim = EFFECTS[intro.effect.fx];
    const learned = {
      calm: { liked: [], disliked: [victim] },
      build: { liked: [], disliked: [] },
      drop: { liked: [], disliked: [] }
    };
    expect(calmLooks(learned)).not.toContain(victim);
  });
});

describe("favoredTwice", () => {
  const look = (name: string) => ({ name, period: 1 });
  it("puts a favorite in twice, half the list apart", () => {
    const out = favoredTwice([look("A"), look("B"), look("C"), look("D")], new Set(["A"]));
    expect(out.map((l) => l.name)).toEqual(["A", "B", "C", "A", "D"]);
  });
  it("never puts a look right after itself, round and round", () => {
    for (const n of [1, 2, 3, 5]) {
      const looks = Array.from({ length: n }, (_, i) => look(String(i)));
      const out = favoredTwice(looks, new Set(looks.map((l) => l.name)));
      if (out.length > 1)
        out.forEach((l, i) => expect(l.name).not.toBe(out[(i + 1) % out.length].name));
    }
  });
});
