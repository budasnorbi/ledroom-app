import { execFileSync, spawnSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { laneValue } from "@backend/nest/features/led/automation";
import { tempoOf } from "@backend/nest/features/led/tempo";
import { afterAll, describe, expect, it, vi } from "vitest";
import { PYTHON } from "../python";

// deep_analyse.py needs it even with the other packages stubbed
const hasNumpy = spawnSync(PYTHON, ["-c", "import numpy"]).status === 0;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "show-gen-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

/** A WAV file of silence, for the runs that only need a song ffmpeg can read. */
const silence = (name: string) => {
  const file = path.join(dir, name);
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "anullsrc", "-t", "0.1", file]);
  return file;
};

type Key = { t: number; v: number };
type Made = {
  id: string;
  parentId?: string;
  layer?: number;
  startMs: number;
  endMs: number;
  label?: string;
  automation?: { bri?: Key[]; ix?: Key[]; c1?: Key[] };
  effect?: { fxName: string; c2: number; col: number[][]; dir?: number; period?: number };
};

type Looks = Record<
  string,
  number | { swing: number } | { motion: number; depth?: number } | { light: number; both?: number }
>;

const BEAT_MS = 500;
const POOL = ["Meter", "Fill Up", "Ramp", "Comet", "Sparks", "Glitter", "Strobe"].map(
  (n) => `Fest ${n}`
);

/** make_show.py's regions for a song of these phrases ([kind, bars, beats of fill at the end]), kick and bass where `plays` says (in every chorus); the grid ends `missingBeats` before the last phrase does. */
function makeShow(
  phrases: [string, number, number?][],
  gridOffsetMs: number,
  missingBeats = 0,
  other = (_beat: number) => 0.5,
  plays?: (beat: number) => boolean,
  /** Main looks: how often each blinks over a cycle, or more of its profile (light.ts). */
  looks: Looks = { "Fest Bars Run": 0 },
  /** How loud drums and bass play at a beat, where that is not `plays`; the kick per 16th note. */
  level: {
    drums?: (beat: number) => number;
    bass?: (beat: number) => number;
    vocals?: (beat: number) => number;
    kick?: (sixteenth: number) => number;
    /** The 16ths of a bar the bass plays on, the beats without a beat, how loud lead and bass are (0..1). */
    riff?: number[];
    silent?: (beat: number) => boolean;
    sound?: (ms: number) => number;
  } = {},
  /** The bass's note at a beat; the main looks have a Size slider then. */
  bassNote?: (beat: number) => number,
  /** How loud the voice sings (0..1) at a time in ms; it leads the drops then. */
  voice?: (ms: number) => number,
  /** What the other songs use (db.ts `used`). */
  used: {
    intros?: Record<string, number>;
    parts?: { startMs: number; endMs: number; label: string }[];
  } = {}
): Made[] {
  let beat = 1;
  const cut = phrases.map(([kind, bars, fill]) => {
    const from = beat;
    beat += 4 * bars;
    return { kind, label: kind, beat: from, endBeat: beat, fillBeat: fill ? beat - fill : null };
  });
  const n = beat - 1 - missingBeats;
  const kindAt = (b: number) => cut.find((p) => b + 1 >= p.beat && b + 1 < p.endBeat)!.kind;
  const per = (loud: number, quiet: number) =>
    Array.from({ length: n }, (_, b) => ((plays?.(b) ?? kindAt(b) === "chorus") ? loud : quiet));
  const hits = (at: number[]) =>
    Array.from({ length: 4 * n }, (_, s) => (at.includes(s % 16) ? 1 : 0));
  const curve = { stepMs: 10, level: new Array(n * 50).fill(0.5) };
  const file = (name: string, data?: unknown) => {
    const f = path.join(dir, name);
    if (data) fs.writeFileSync(f, JSON.stringify(data));
    return f;
  };
  const out = file("show.json");
  execFileSync(PYTHON, [
    "tools/show-gen/make_show.py",
    file("song.json", {
      id: "1",
      decodedS: (n * BEAT_MS) / 1000,
      beats: Array.from({ length: n }, (_, b) => ({ ms: b * BEAT_MS, bar: (b % 4) + 1 })),
      structure: { gap: Array.from({ length: n }, (_, b) => level.silent?.(b) ?? false) },
      phrases: { mood: "high", phrases: cut },
      cues: []
    }),
    file("deep.json", {
      allin1: { segments: [] },
      bands: { low: per(1, 0.3), mid: per(1, 0.5), high: per(1, 0.3) },
      stems: {
        vocals: per(voice ? 1 : 0, 0).map((v, b) => level.vocals?.(b) ?? v),
        drums: per(1, 0.2).map((v, b) => level.drums?.(b) ?? v),
        bass: per(1, 0.2).map((v, b) => level.bass?.(b) ?? v),
        other: Array.from({ length: n }, (_, b) => other(b))
      },
      facts: {
        hits: {
          kick: hits([0, 4, 8, 12]).map((v, s) => level.kick?.(s) ?? v),
          snare: hits([]),
          hat: hits([]),
          bass: hits(level.riff ?? [0, 6]),
          lead: hits([])
        },
        gridOffsetMs,
        melody: new Array(n).fill(null),
        ...(bassNote && {
          notes: {
            stepMs: 20,
            lead: new Array(25 * n).fill(null),
            voice: new Array(25 * n).fill(null),
            bass: Array.from({ length: 25 * n }, (_, i) => bassNote(i / 25))
          }
        }),
        voice: voice
          ? { stepMs: 10, level: Array.from({ length: n * 50 }, (_, i) => voice(i * 10)) }
          : curve,
        sound: level.sound
          ? { stepMs: 10, level: Array.from({ length: n * 50 }, (_, i) => level.sound!(i * 10)) }
          : curve,
        stemDb: { vocals: voice ? 0 : -60, drums: 0, bass: 0, other: -40 },
        energy: { tempo: 120 }
      }
    }),
    file("catalog.json", {
      effects: ["Solid", ...POOL, ...Object.keys(looks)],
      fxdata: new Array(1 + POOL.length + Object.keys(looks).length).fill(
        bassNote || voice ? "Rate,Size;;" : ""
      )
    }),
    "strip",
    out,
    file("used.json", used),
    file(
      "profiles.json",
      Object.fromEntries(
        Object.entries(looks).map(([name, blinks]) => [
          name,
          Object.fromEntries(
            ["stock", "copies", "wide", "full", "tuned", "open"].map((v) => [
              v,
              {
                light: 0.6,
                motion: 1,
                depth: 0,
                peak: 0,
                ...(typeof blinks === "number" ? { blinks } : blinks)
              }
            ])
          )
        ])
      )
    )
  ]);
  return JSON.parse(fs.readFileSync(out, "utf8")).regions;
}

describe("sections start where the kick and the bass do", () => {
  const bar = (n: number) => (n - 1) * 4 * BEAT_MS;
  const base = (shows: Made[]) =>
    shows.filter((r) => (r.layer ?? 0) === 0).sort((a, b) => a.startMs - b.startMs);
  const at = (shows: Made[], ms: number) => {
    const on = base(shows).find((r) => r.startMs <= ms && ms < r.endMs);
    return on?.label ?? shows.find((r) => r.id === on?.parentId)?.label;
  };
  /** Beats of bars `from` to `to`, 1-based. */
  const inBars = (from: number, to: number) => (beat: number) =>
    beat >= 4 * (from - 1) && beat < 4 * to;
  const phrases: [string, number][] = [
    ["intro", 8],
    ["chorus", 16],
    ["down", 8],
    ["outro", 8]
  ];

  it("keeps to the arrangement the DJ approved: their edges, names and fills", () => {
    const song: [string, number, number?][] = [
      ["intro", 8],
      ["up", 8],
      ["chorus", 16],
      ["down", 8],
      ["outro", 8]
    ];
    const make = (parts?: { startMs: number; endMs: number; label: string }[]) =>
      makeShow(song, 0, 0, undefined, undefined, undefined, undefined, undefined, undefined, {
        parts
      });
    const looks = (shows: Made[]) =>
      base(shows).map((r) => [r.startMs, r.endMs, at(shows, r.startMs)]);
    const part = (from: number, to: number, label: string) => ({
      startMs: bar(from),
      endMs: bar(to),
      label
    });
    vi.stubEnv("SHOW_GEN_ARRANGEMENT", "1");
    const plain = base(make()).map(({ startMs, endMs, label }) => ({
      startMs,
      endMs,
      label: label!
    }));
    const again = base(make(plain)).map(({ startMs, endMs, label }) => ({ startMs, endMs, label }));
    vi.unstubAllEnvs();
    expect(again).toEqual(plain); // approved as it was: nothing moves
    expect(looks(make(plain))).toEqual(looks(make()));
    // the drop two bars later, its last bar a fill, a break renamed to a groove
    const mine = make([
      part(1, 9, "1 Intro"),
      part(9, 18, "2 Build"),
      part(18, 19, "3 Pre-drop"),
      part(19, 32, "4 Drop"),
      part(32, 33, "5 Fill"),
      part(33, 41, "Groove"),
      part(41, 49, "7 Outro")
    ]);
    expect(at(mine, bar(17))).toMatch(/^Build/);
    expect(at(mine, bar(19))).toMatch(/^Drop/);
    const edges = base(mine).map((r) => r.startMs);
    for (const b of [9, 18, 19, 32, 33, 41]) expect(edges).toContain(bar(b));
    expect(edges).not.toContain(bar(17));
    expect(at(mine, bar(33))).toMatch(/^Kick pulse/); // a groove's look
  });

  it("make_show.py passes its own checks", () => {
    execFileSync(PYTHON, ["tools/show-gen/make_show.py", "--selfcheck"], { stdio: "pipe" });
  });

  it("parts that sound alike look alike, what one adds shows on top", () => {
    const shows = makeShow(
      [
        ["intro", 8],
        ["chorus", 8],
        ["down", 8],
        ["chorus", 8],
        ["outro", 8]
      ],
      0,
      0,
      undefined,
      undefined,
      { "Fest Bars Run": 0, "Fest Dots Run": 0 },
      {
        vocals: (b) => (inBars(25, 32)(b) ? 1 : 0),
        drums: (b) => (inBars(17, 24)(b) ? 0.9 : inBars(9, 16)(b) || inBars(25, 32)(b) ? 1 : 0)
      },
      undefined,
      () => 1
    );
    const look = (n: number) => at(shows, bar(n))!.replace(/^.*: /, "");
    expect(look(26)).toBe(look(10));
    expect(look(34)).toBe(look(2)); // the outro like the intro, not like the drop
    const onTop = (n: number) =>
      shows.filter((r) => r.layer && r.startMs <= bar(n) && bar(n) < r.endMs).map((r) => r.label);
    expect(onTop(28).some((l) => l?.startsWith("Vocal"))).toBe(true);
    expect(onTop(12).some((l) => l?.startsWith("Vocal"))).toBe(false);
  });

  it("a song that ends in its last drop: rekordbox's Outro after a build (136719516 bar 81)", () => {
    const ends = (before: string) =>
      makeShow(
        [
          ["intro", 8],
          [before, 8],
          ["outro", 10]
        ],
        0,
        0,
        undefined,
        inBars(17, 24)
      );
    const shows = ends("up");
    expect(at(shows, bar(17))).toMatch(/^Drop/);
    const last = base(shows).at(-1)!;
    expect([last.startMs, last.endMs]).toEqual([bar(25), bar(27)]);
    expect(last.automation!.bri!.at(-1)!.v).toBeLessThan(last.automation!.bri![0].v);
    // full to the phrase's end: the bar that rings out after it fades, it is not dark
    const full: [string, number][] = [
      ["intro", 8],
      ["up", 8],
      ["outro", 8]
    ];
    const ring = base(makeShow(full, 0, -4, undefined, inBars(17, 24))).at(-1)!;
    expect([ring.startMs, ring.endMs]).toEqual([bar(25), bar(26)]);
    // a mash-up's Outro with more song after it: the next part keeps its own look
    const more: [string, number][] = [...full.slice(0, 2), ["outro", 10], ["down", 8]];
    expect(at(makeShow(more, 0, 0, undefined, inBars(17, 24)), bar(28))).toMatch(/^Break/);
    // after a break it is the way out, as before
    expect(at(ends("down"), bar(17))).not.toMatch(/^Drop/);
  });

  // one kick a beat, drums and the lead as given per bar: what a part sounds like
  const sound = (
    parts: [string, number][],
    drums: (bar: number) => number,
    lead: (bar: number) => number,
    level: { bass?: (bar: number) => number; kick?: (bar: number) => boolean } = {},
    plays?: (beat: number) => boolean,
    kickEvery = 1
  ) => {
    const inBar = (b: number) => Math.floor(b / 4) + 1;
    return makeShow(
      parts,
      0,
      0,
      (b) => lead(inBar(b)),
      plays,
      {
        "Fest Bars Run": 0,
        "Fest Dots Orbit": 0,
        "Fest Waves Drift": 0,
        "Fest Plasma": 0,
        "Fest Heartbeat": 0
      },
      {
        drums: (b) => drums(inBar(b)),
        bass: (b) => level.bass?.(inBar(b)) ?? 0.2,
        kick: (s) => (s % (4 * kickEvery) === 0 && (level.kick?.(inBar(s / 4)) ?? true) ? 1 : 0)
      }
    );
  };
  const effectAt = (shows: Made[], n: number) => at(shows, bar(n))!.split(": ")[1];

  it("an Outro or Intro in the middle of a mash-up is no way out and no drop: what plays there", () => {
    const song = (middle: string, full: boolean) =>
      sound(
        [["intro", 8], ["chorus", 16], ["down", 8], [middle, 8], ["down", 8], ["chorus", 8], ["outro", 8]],
        (n) => ((n > 8 && n <= 24) || (full && n > 32 && n <= 40) || n > 48 ? 1 : 0.75),
        () => 0.5,
        { bass: (n) => ((n > 8 && n <= 24) || (full && n > 32 && n <= 40) || n > 48 ? 1 : 0.2) }
      ); // prettier-ignore
    for (const middle of ["outro", "intro"]) {
      expect(at(song(middle, false), bar(33))).toMatch(/^Kick pulse/);
      const full = song(middle, true); // the DJ, 2026-12-28
      expect(at(full, bar(33))).toMatch(/^Bass groove/);
      // the only fade is the closing one
      const fades = base(full).filter(
        ({ automation: a }) => a?.bri && a.bri[0].v > a.bri.at(-1)!.v
      );
      expect(fades.map((r) => r.startMs)).toEqual([bar(57)]);
    }
  });

  it("an outro of two phrases is one fade, not two", () => {
    const shows = makeShow([["intro", 8], ["chorus", 16], ["outro", 8], ["outro", 8]], 0); // prettier-ignore
    const fade = base(shows).filter((r) => r.startMs >= bar(25));
    const light = fade.flatMap((r) => r.automation!.bri!.map((k) => k.v));
    expect(light).toEqual([...light].sort((a, b) => b - a));
    expect(fade.at(-1)!.endMs).toBe(bar(41));
  });

  it.each([
    [
      "a breakdown of kicks after the intro",
      [
        ["intro", 8],
        ["down", 8],
        ["outro", 8]
      ],
      9
    ],
    [
      "the outro of a song without a drop",
      [
        ["intro", 8],
        ["down", 8],
        ["outro", 8]
      ],
      17
    ],
    [
      "the second half of a long Up",
      [
        ["intro", 4],
        ["up", 40],
        ["chorus", 8],
        ["outro", 8]
      ],
      17
    ]
  ] as [string, [string, number][], number][])(
    "%s takes a look of its own when it sounds different",
    (_, parts, from) => {
      const inDrop = parts.flatMap(([kind, n]) => Array<boolean>(n).fill(kind === "chorus"));
      const bass = { bass: (n: number) => (inDrop[n - 1] ? 1 : 0.2) };
      const drums = (quiet: number) => (n: number) => (n < from ? quiet : 1);
      const shows = sound(parts, drums(0.3), (n) => (n < from ? 0.45 : 0), bass);
      expect(effectAt(shows, from)).not.toBe(effectAt(shows, from - 2));
      const same = sound(
        parts,
        (n) => (inDrop[n - 1] ? 1 : 0.8),
        () => 0.3,
        bass
      );
      expect(effectAt(same, from)).toBe(effectAt(same, from - 2));
    }
  );

  it("a build is one look from its first bar, though it sounds like the intro there (83114349 bar 9)", () => {
    const parts: [string, number][] = [["intro", 8], ["up", 16], ["chorus", 8], ["outro", 8]]; // prettier-ignore
    const full = (n: number) => n > 24 && n <= 32;
    const shows = sound(parts, (n) => (full(n) ? 1 : 0.8), () => 0.3, { bass: (n) => (full(n) ? 1 : 0.2) }); // prettier-ignore
    const builds = base(shows).filter((r) => r.label?.startsWith("Build"));
    expect(builds.map((r) => r.startMs)).toEqual([bar(9)]);
    expect(effectAt(shows, 9)).not.toBe(effectAt(shows, 7));
  });

  it("a break that sounds clearly different from the one before it takes another look (158998567 bar 58)", () => {
    const song = (bass: number) =>
      sound(
        [["intro", 8], ["chorus", 16], ["down", 8], ["down", 8], ["outro", 8]],
        (n) => (n > 8 && n <= 24 ? 1 : n <= 32 ? 0.6 : bass),
        (n) => (n <= 32 ? 0.2 : bass),
        { bass: (n) => (n > 8 && n <= 24 ? 1 : 0.2), kick: (n) => n <= 24 }
      ); // prettier-ignore
    const other = song(0.95);
    expect(at(other, bar(25))).toMatch(/^Break/);
    expect(at(other, bar(33))).toMatch(/^Break/);
    expect(effectAt(other, 33)).not.toBe(effectAt(other, 25));
    const alike = song(0.5);
    expect(effectAt(alike, 33)).toBe(effectAt(alike, 25));
  });

  it("a break after a drop starts on the song's break look, though a long one ended on another", () => {
    const shows = sound(
      [["intro", 8], ["down", 48], ["up", 8], ["chorus", 16], ["down", 8], ["outro", 8]],
      (n) => (n > 56 && n <= 80 ? 1 : 0.2),
      () => 0.5,
      { bass: (n) => (n > 64 && n <= 80 ? 1 : 0.2), kick: (n) => n > 56 && n <= 80 }
    ); // prettier-ignore
    expect(effectAt(shows, 54)).not.toBe(effectAt(shows, 9));
    expect(effectAt(shows, 81)).toBe(effectAt(shows, 9));
  });

  it("a voice without a kick keeps no look of the groove after it (114538624 bar 53)", () => {
    const shows = sound(
      [["intro", 8], ["up", 8], ["chorus", 16], ["up", 8], ["up", 8], ["outro", 8]],
      (n) => (n > 16 && n <= 32 ? 1 : n > 32 && n <= 40 ? 0.3 : 0.9),
      () => 0.5,
      { bass: (n) => (n > 16 && n <= 32 ? 1 : 0.7), kick: (n) => n <= 32 || n > 40 }
    ); // prettier-ignore
    expect(at(shows, bar(33))).toMatch(/^Break/);
    expect(at(shows, bar(41))).toMatch(/^Bass groove/);
  });

  it("a breakdown's heartbeat answers the one before it (238810097 bar 159)", () => {
    const shows = sound(
      [["intro", 8], ["chorus", 16], ["down", 8], ["down", 8], ["outro", 8]],
      (n) => (n > 8 ? 1 : 0.2),
      () => 0.5,
      { bass: (n) => (n > 8 && n <= 24 ? 1 : 0.7) }
    ); // prettier-ignore
    const beats = shows.filter((r) => r.label?.startsWith("Heartbeat"));
    expect(beats.map((r) => r.startMs)).toEqual([bar(25), bar(33)]);
    expect(beats[1].effect!.col).not.toEqual(beats[0].effect!.col);
  });

  it("a last part with no drop after it does not climb (193442525 bar 154)", () => {
    const calm = { kick: () => 0 };
    const parts: [string, number][] = [
      ["intro", 8],
      ["down", 8],
      ["up", 8]
    ];
    for (const song of [[...parts, ["outro", 8]] as typeof parts, parts]) {
      const shows = makeShow(song, 0, 0, undefined, undefined, undefined, calm);
      expect(shows.filter((r) => r.label?.startsWith("Build"))).toEqual([]);
      expect(at(shows, bar(17))).toMatch(/^Break/);
    }
  });

  it("an outro without kick or bass in a song without a drop takes no beat look", () => {
    const shows = makeShow(
      [
        ["intro", 8],
        ["down", 8],
        ["outro", 8]
      ],
      0,
      0,
      undefined,
      undefined,
      undefined,
      { kick: () => 0 }
    );
    expect(at(shows, bar(17))).toMatch(/^Synth flow/);
  });

  it.each(["down", "up"])("48 bars of %s do not stay on one look (193442525 bar 32)", (kind) => {
    const looks = { "Fest Plasma": 0, "Fest Drift": 0, "Fest Bars Run": 0 };
    const kick = { kick: (s: number) => (kind === "up" && s % 4 === 0 ? 1 : 0) };
    const shows = makeShow(
      [
        ["intro", 8],
        [kind, 48],
        ["outro", 8]
      ],
      0,
      0,
      undefined,
      () => kind === "up",
      looks,
      { ...kick, bass: () => 0.6 }
    );
    const first = at(shows, bar(9));
    expect(at(shows, bar(40))).toBe(first);
    expect(at(shows, bar(42))).not.toBe(first);
  });

  it("40 bars of break in parts of 8, 16 and 16 do not stay on one look (29982795 bar 97)", () => {
    const shows = makeShow(
      [
        ["intro", 8],
        ["down", 8],
        ["down", 32],
        ["outro", 8]
      ],
      0,
      0,
      undefined,
      () => false,
      { "Fest Plasma": 0, "Fest Drift": 0, "Fest Bars Run": 0 },
      { kick: () => 0, bass: () => 0.6 }
    );
    const first = at(shows, bar(9));
    expect(at(shows, bar(32))).toBe(first);
    expect(at(shows, bar(34))).not.toBe(first);
  });

  it("a voice over a steady kick gets its glow (208483693 bars 72-86)", () => {
    const shows = makeShow(
      [
        ["intro", 8],
        ["up", 16],
        ["outro", 8]
      ],
      0,
      0,
      undefined,
      (b) => b >= 32 && b < 96,
      undefined,
      { kick: (s) => (s % 4 === 0 ? 1 : 0), bass: () => 0.6 },
      undefined,
      () => 1
    );
    expect(at(shows, bar(9))).toMatch(/groove|pulse/);
    const [glow] = shows.filter((r) => r.label?.startsWith("Vocal"));
    expect([glow?.startMs, glow?.endMs]).toEqual([bar(9), bar(25)]);
  });

  it("a groove whose second color lights more LEDs is turned down for it (234165036 bar 9)", () => {
    const groove = (look: Looks[string]) =>
      makeShow(
        [
          ["intro", 8],
          ["up", 16],
          ["outro", 8]
        ],
        0,
        0,
        undefined,
        (b) => b >= 32 && b < 96,
        { "Beat Chase": look },
        { kick: (s) => (s % 4 === 0 ? 1 : 0), bass: () => 0.6 }
      ).find((r) => r.startMs === bar(9) && !r.layer)!.automation!.bri![0].v;
    const one = groove({ light: 0.4 });
    expect(groove({ light: 0.4, both: 0.8 }) / one).toBeCloseTo(0.5, 1);
  });

  it("a missing or cut stem or curve stops with a reason LEDroom can show", () => {
    makeShow(phrases, 0);
    const whole = fs.readFileSync(path.join(dir, "deep.json"), "utf8");
    const song = fs.readFileSync(path.join(dir, "song.json"), "utf8");
    type Curve = { level: number[] };
    type Analysis = {
      stems: Record<string, (number | null)[]>;
      facts: { hits: Record<string, number[]>; voice: Curve; sound: Curve; melody?: null[] };
    };
    type Beats = { phrases: { phrases: { beat: number; endBeat: number }[] } };
    const reason = (change: (deep: Analysis, song: Beats) => void) => {
      const [d, s] = [JSON.parse(whole), JSON.parse(song)];
      change(d, s);
      fs.writeFileSync(path.join(dir, "deep.json"), JSON.stringify(d));
      fs.writeFileSync(path.join(dir, "song.json"), JSON.stringify(s));
      const files = ["song", "deep", "catalog", "strip", "none", "used", "profiles"];
      const argv = files.map((f) => path.join(dir, `${f}.json`));
      const run = spawnSync(PYTHON, ["tools/show-gen/make_show.py", ...argv]);
      expect(fs.existsSync(path.join(dir, "none.json"))).toBe(false);
      return `${run.stderr}`.trim();
    };
    const lacks = (what: string) =>
      `Error: the analysis has no usable ${what}: analyse the song again (run.mjs without --reuse)`;
    expect(reason((d) => delete d.stems.vocals)).toBe(lacks("vocals stem"));
    expect(reason((d) => d.stems.drums.splice(50))).toBe(lacks("drums stem"));
    expect(reason((d) => (d.stems.bass[3] = null))).toBe(lacks("bass stem"));
    expect(reason((d) => d.facts.hits.kick.splice(9))).toBe(lacks("kick hits"));
    expect(reason((d) => (d.facts.voice.level = []))).toBe(lacks("voice curve"));
    expect(reason((d) => d.facts.sound.level.splice(100))).toBe(lacks("sound curve"));
    expect(reason((d) => delete d.facts.melody)).toBe(lacks("melody"));
    expect(reason((_, s) => (s.phrases.phrases = []))).toMatch(/^Error: .*no phrases/);
    expect(reason((_, s) => (s.phrases.phrases = [{ ...s.phrases.phrases[0], beat: 9000, endBeat: 9100 }])))
      .toMatch(/^Error: .*outside the song's beats/); // prettier-ignore
  });

  it("a break takes a drop's last two bars without a kick (246695722 bar 55)", () => {
    const out = inBars(23, 32);
    const shows = makeShow(phrases, 0, 0, undefined, undefined, undefined, {
      drums: (b) => (out(b) ? 0.7 : 1),
      bass: (b) => (inBars(9, 24)(b) ? 1 : 0.2),
      kick: (s) => (s % 4 || out(s / 4) ? 0 : 1)
    });
    expect(at(shows, bar(22))).toMatch(/^Drop/);
    expect(base(shows).find((r) => r.label?.startsWith("Break"))?.startMs).toBe(bar(23));
  });

  it("a build takes a drop's last two bars without a kick (162075258 bar 71)", () => {
    const out = inBars(23, 32);
    const song: [string, number][] = [["intro", 8], ["chorus", 16], ["up", 8], ["chorus", 8], ["outro", 8]]; // prettier-ignore
    const shows = makeShow(song, 0, 0, undefined, undefined, undefined, {
      drums: (b) => (out(b) ? 0.7 : 1),
      bass: (b) => (out(b) ? 0.2 : 1),
      kick: (s) => (s % 4 || out(s / 4) ? 0 : 1)
    });
    expect(at(shows, bar(22))).toMatch(/^Drop/);
    expect(at(shows, bar(23))).toMatch(/^Build/);
  });

  it("two bars without kick and bass inside a drop are one rise, no drop look (68225382 bar 119)", () => {
    const out = inBars(15, 16);
    const song = (drums: number, bass: number) =>
      makeShow(phrases, 0, 0, undefined, undefined, undefined, {
        drums: (b) => (out(b) ? drums : 1),
        bass: (b) => (out(b) ? bass : inBars(9, 24)(b) ? 1 : 0.2),
        kick: (s) => (s % 4 || out(s / 4) ? 0 : 1)
      });
    const fill = base(song(0.88, 0.2)).find((r) => r.startMs === bar(15))!;
    expect(fill.label).toMatch(/^Fill: (?!Strobe)/);
    expect(fill.endMs).toBe(bar(17));
    // drums and bass as loud as ever: only the kick was not heard, the drop runs on
    expect(at(song(1, 1), bar(15))).toMatch(/^Drop/);
  });

  it("a drop's bar without a kick is a down bar though the drums stay loud (83114349 bar 24)", () => {
    const out = inBars(16, 16);
    const shows = makeShow(phrases, 0, 0, undefined, undefined, undefined, {
      drums: (b) => (out(b) ? 0.7 : 1),
      kick: (s) => (s % 4 || out(s / 4) ? 0 : 1)
    });
    expect(at(shows, bar(17) - BEAT_MS)).toMatch(/^Fill/);
    expect(at(shows, bar(17))).toMatch(/^Drop/);
  });

  it("a bar without a kick doesn't cut the rise a drop eases off into (144165591 bar 48)", () => {
    const easy = inBars(21, 32);
    const song: [string, number][] = [
      ["intro", 8],
      ["chorus", 8],
      ["chorus", 16],
      ["outro", 8]
    ];
    const shows = makeShow(song, 0, 0, undefined, undefined, undefined, {
      drums: (b) => (easy(b) ? 0.7 : 1),
      bass: (b) => (easy(b) ? 0.7 : 1),
      kick: (s) => (s % 4 || inBars(23, 23)(s / 4) ? 0 : 1)
    });
    const rises = base(shows).filter((r) => r.label?.startsWith("Rise"));
    expect(rises.map((r) => [r.startMs, r.endMs])).toEqual([[bar(21), bar(33)]]);
  });

  it("a half-time drop is a drop, under a voice only in rekordbox's Chorus, a softer one is none", () => {
    const song = (
      kickIn: (b: number) => boolean,
      voice?: (ms: number) => number,
      drums = 1,
      kind = "chorus",
      bass = 1
    ) =>
      makeShow(
        [["intro", 8], ["up", 8], [kind, 16], ["down", 8], ["outro", 8]],
        0, 0, undefined, undefined, { "Fest Bars Run": 0, "Fest Heartbeat": 0 },
        {
          bass: (b) => (inBars(17, 32)(b) ? bass : 0.2),
          drums: (b) => (inBars(17, 32)(b) ? drums : 0.2),
          kick: (s) => (s % 4 === 0 && (inBars(17, 32)(s / 4) ? kickIn(s / 4) : s < 256) ? 1 : 0)
        },
        undefined,
        voice
      ); // prettier-ignore
    const once = (b: number) => b % 4 === 0;
    for (const n of [17, 25, 32]) expect(at(song(once), bar(n))).toMatch(/^Drop/);
    expect(
      at(
        song((b) => once(b) && b % 16 !== 12),
        bar(17)
      )
    ).toMatch(/^Drop/); // a bar without it
    expect(
      at(
        song((b) => b % 16 === 0),
        bar(17)
      )
    ).not.toMatch(/^Drop/);
    const sing = () => 1;
    // the bass rests between its slow notes (39226353 bars 73-89, a drop to the DJ)
    expect(at(song(once, sing, 1, "chorus", 0.7), bar(17))).toMatch(/^Drop/);
    expect(at(song(once, sing, 1, "down"), bar(17))).not.toMatch(/^Drop/);
    // softer drums: none beside a full drop; a song without any drop is measured against its own Chorus
    const both = makeShow(
      [["intro", 8], ["up", 8], ["chorus", 16], ["down", 8], ["up", 8], ["chorus", 16], ["outro", 8]],
      0, 0, undefined, undefined, { "Fest Bars Run": 0, "Fest Heartbeat": 0 },
      {
        bass: (b) => (inBars(17, 32)(b) || inBars(49, 64)(b) ? 1 : 0.2),
        drums: (b) => (inBars(17, 32)(b) ? 0.85 : inBars(49, 64)(b) ? 1 : 0.2),
        kick: (s) => (s % 4 === 0 && (inBars(17, 32)(s / 4) ? once(s / 4) : true) ? 1 : 0)
      }
    ); // prettier-ignore
    expect(at(both, bar(17))).not.toMatch(/^Drop/);
    expect(at(both, bar(49))).toMatch(/^Drop/);
    expect(at(song(once, undefined, 0.85), bar(17))).toMatch(/^Drop/);
    expect(at(song(once, undefined, 0.6), bar(17))).not.toMatch(/^Drop/); // too soft for any song
  });

  it("a half-time drop moves with the slow beat: looks over two beats (39226353 bar 73)", () => {
    const song = (beats: number) =>
      makeShow(phrases, 0, 0, undefined, undefined, undefined, {
        // half time as in 39226353: a second, syncopated kick in each bar
        kick: (s) => (s % (4 * beats) === 0 || (beats > 1 && s % 16 === 10) ? 1 : 0)
      });
    const drop = (shows: Made[]) => base(shows).filter((r) => r.label?.startsWith("Drop"));
    expect(new Set(drop(song(4)).map((r) => r.effect!.period))).toEqual(new Set([2]));
    expect(new Set(drop(song(1)).map((r) => r.effect!.period))).toEqual(new Set([1]));
  });

  it("a break's heartbeat beats half as fast under a half-time beat", () => {
    const beat = (beats: number) =>
      sound(
        [["intro", 8], ["down", 8], ["outro", 8]],
        () => 1,
        () => 0.5,
        { bass: (n) => (n > 8 && n <= 16 ? 1 : 0.2) },
        undefined,
        beats
      ).find((r) => r.label?.startsWith("Heartbeat"))!.effect!.period; // prettier-ignore
    expect([beat(1), beat(4)]).toEqual([1, 2]);
  });

  it("a fill into each drop grows to white, no strobe, another one for the next drop", () => {
    const shows = makeShow([["intro", 8], ["chorus", 8], ["down", 8], ["up", 8], ["chorus", 8], ["outro", 8]], 0); // prettier-ignore
    const leads = leadIns(shows);
    expect(leads).toHaveLength(2);
    expect(new Set(leads.map((r) => r.label)).size).toBe(2);
    for (const { label, automation } of leads) {
      expect(label).not.toMatch(/Strobe|Comet/);
      expect(automation!.bri!.at(-1)!.v).toBeGreaterThan(automation!.bri![0].v);
      expect(automation!.col0!.at(-1)!.v).toEqual([255, 255, 255]);
    }
  });

  const leadIns = (shows: Made[]) =>
    shows.filter(
      (r) =>
        r.label?.startsWith("Fill: ") &&
        shows.some((d) => d.label?.startsWith("Drop") && Math.abs(d.startMs - r.endMs) < 2)
    );
  it("a drop straight out of the intro gets its lead-in, the intro keeps its parts", () => {
    const shows = makeShow(phrases, 0);
    expect(leadIns(shows).map((r) => [r.startMs, r.endMs])).toEqual([
      [bar(9) - 2 * BEAT_MS, bar(9)]
    ]);
    const intro = shows.filter((r) => r.startMs < bar(9) - 2 * BEAT_MS);
    expect(intro.map((r) => r.startMs)).toEqual(
      makeShow([["intro", 8], ["down", 8], ["outro", 8]], 0).filter((r) => r.startMs < bar(9)).map((r) => r.startMs)
    ); // prettier-ignore
    expect(intro.every((r) => !r.layer)).toBe(true);
  });

  describe("the intro (the DJ on 249627288, 2026-12-28)", () => {
    const PULSE = { motion: 1, depth: 1 };
    const LOOKS: Looks = { "Fest Bars Run": PULSE, "Fest Dots Run": PULSE, "Fest Rings": PULSE };
    const intro = (used = {}) =>
      base(
        makeShow([["intro", 8], ["chorus", 8], ["outro", 8]], 0, 0, undefined, undefined, LOOKS, undefined, undefined, undefined, used) // prettier-ignore
      )[0];

    it("is one region on one look, from half its light up", () => {
      const { startMs, endMs, automation } = intro();
      expect([startMs, endMs]).toEqual([0, bar(9) - 2 * BEAT_MS]); // up to the lead-in of the drop
      const light = automation!.bri!.map((k) => k.v);
      expect(light[0]).toBeGreaterThanOrEqual(60);
      expect(light.at(-1)).toBeGreaterThan(1.7 * light[0]);
    });

    it("takes the look fewest songs open with, in other colors when one song has it", () => {
      const [a, b] = Object.keys(LOOKS).filter((n) => n !== "Fest Bars Run"); // the drop's
      expect(intro({ intros: { [a]: 1 } }).effect!.fxName).toBe(b);
      expect(intro({ intros: { [b]: 1 } }).effect!.fxName).toBe(a);
      const again = intro({ intros: { [a]: 1, [b]: 2 } }).effect!;
      expect(again.fxName).toBe(a);
      expect(again.col[0]).not.toEqual(intro({ intros: { [b]: 1 } }).effect!.col[0]);
    });

    it("never takes a look the DJ does not want because no song opens with it", () => {
      const looks: Looks = { "Fest Bars Run": PULSE, "Fest Negative": PULSE };
      const [first] = base(
        makeShow([["intro", 8], ["chorus", 8], ["outro", 8]], 0, 0, undefined, undefined, looks, undefined, undefined, undefined, { intros: { "Fest Bars Run": 2 } }) // prettier-ignore
      );
      expect(first.effect!.fxName).toBe("Fest Bars Run");
    });
  });

  it("a pad in the vocal stem gets no glow, a singer does (249627288 bars 15-20)", () => {
    const glows = (loud: number) =>
      makeShow([["intro", 8], ["down", 8], ["chorus", 8], ["outro", 8]], 0, 0, undefined, undefined, undefined, { vocals: (b) => (inBars(9, 16)(b) ? loud : 0) }, undefined, () => 1) // prettier-ignore
        .filter((r) => r.label?.startsWith("Vocal")).length;
    expect(glows(1)).toBeGreaterThan(0);
    expect(glows(0.6)).toBe(0);
  });

  it("puts no white hits on a drop or a build's drum roll (the DJ, 2026-12-28)", () => {
    const show = makeShow([["intro", 8], ["up", 8], ["chorus", 8], ["outro", 8]], 0); // prettier-ignore
    expect(show.some((r) => r.label?.startsWith("Drop"))).toBe(true);
    expect(show.filter((r) => r.effect?.fxName === "Solid" || r.label?.startsWith("Hit"))).toEqual(
      []
    );
  });

  it("the rise covers a drop's whole last bar when kick and bass leave (158998567 bar 49)", () => {
    const rise = (bass: number) => {
      const out = inBars(24, 24);
      const shows = makeShow(phrases, 0, 0, undefined, undefined, undefined, {
        drums: (b) => (out(b) ? 0.5 : 1),
        bass: (b) => (out(b) ? bass : inBars(9, 24)(b) ? 1 : 0.2),
        kick: (s) => (s % 4 || out(s / 4) ? 0 : 1)
      });
      return base(shows).find((r) => r.endMs === bar(25))!;
    };
    expect([rise(0.2).label, rise(0.2).startMs]).toEqual([
      expect.stringMatching(/^Fill: /),
      bar(24)
    ]);
    expect(rise(1).startMs).toBe(bar(25) - 2 * BEAT_MS); // the bass plays on: as before
  });

  it("a stopped kick leaves a dim light that follows the synth, silence stays black (208483693 bar 8)", () => {
    const stop = makeShow([["intro", 8, 4], ["down", 8], ["outro", 8]], 0, 0, undefined, undefined, undefined, {
      silent: inBars(8, 8),
      sound: (ms) => (ms < bar(8) + 2 * BEAT_MS ? 1 : 0)
    }).find((r) => r.label === "Fill stop")!; // prettier-ignore
    const light = (beat: number) =>
      laneValue(stop.automation!.bri as never, beat * BEAT_MS) as number;
    for (const beat of [0.1, 0.5, 1.5]) {
      expect(light(beat)).toBeGreaterThan(30);
      expect(light(beat)).toBeLessThan(80);
    }
    expect(light(2.5)).toBe(0);
    expect(light(3.5)).toBe(0);
  });

  it("a drop starts with its kick and bass, not where rekordbox's phrase does (62622344 bar 85)", () => {
    const late: [string, number][] = [
      ["intro", 8],
      ["down", 8],
      ["up", 8],
      ["chorus", 16],
      ["outro", 8]
    ];
    const full = inBars(22, 40);
    const shows = makeShow(late, 0, 0, undefined, full, undefined, {
      kick: (s) => (s % 4 || !full(s / 4) ? 0 : 1)
    });
    expect(base(shows).find((r) => r.label?.startsWith("Drop"))?.startMs).toBe(bar(22));
  });

  it("a drop on a grid half a beat off its kick is still one (260325100 bar 77)", () => {
    const shows = makeShow(phrases, 0, 0, undefined, undefined, undefined, {
      kick: (s) => (s % 4 === 2 ? 1 : 0)
    });
    expect(at(shows, bar(9))).toMatch(/^Drop/);
  });
});

describe("deep_analyse.py", () => {
  it("takes no half-written stems of a run LEDroom stopped, and leaves none when it fails", ({
    skip
  }) => {
    skip(!hasNumpy, "needs numpy");
    const work = path.join(dir, "stopped");
    const stubs = path.join(dir, "stubs");
    const left = ["demix/htdemucs/a/vocals.wav", "spec/a.npy"].map((f) => path.join(work, f));
    for (const f of left) {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, "half");
    }
    fs.mkdirSync(path.join(stubs, "scipy"), { recursive: true });
    for (const name of ["torch", "librosa", "scipy/__init__", "scipy/signal"])
      fs.writeFileSync(path.join(stubs, `${name}.py`), "");
    fs.appendFileSync(
      path.join(stubs, "torch.py"),
      "class cuda:\n    is_available = staticmethod(lambda: True)\n"
    );
    // allin1 skips what is there; then the graphics card runs out of memory
    fs.writeFileSync(
      path.join(stubs, "allin1.py"),
      `import os
def analyze(path, demix_dir, spec_dir, **_):
    print(os.path.basename(path), "reused" if os.path.exists(demix_dir) or os.path.exists(spec_dir) else "fresh", flush=True)
    os.makedirs(demix_dir, exist_ok=True)
    raise RuntimeError("CUDA out of memory")
`
    );
    const song = path.join(dir, "stopped.json");
    fs.writeFileSync(
      song,
      JSON.stringify({ path: silence("Title .wav"), beats: [{ ms: 0 }, { ms: 500 }] })
    );
    const { stdout, stderr } = spawnSync(
      PYTHON,
      ["tools/show-gen/deep_analyse.py", song, path.join(work, "deep.json"), work],
      {
        env: { ...process.env, PYTHONPATH: stubs, PYTHONDONTWRITEBYTECODE: "1" },
        encoding: "utf8"
      }
    );
    expect(stderr).toContain("CUDA out of memory");
    // under a plain name: Windows has no folder "Title " for the stems of "Title .mp3"
    expect(stdout.trim()).toBe("audio.wav fresh");
    expect(fs.readdirSync(work)).toEqual([]);
  });
});

it("deep_analyse.py hears an MP3 where the app plays it, not late by its encoder's silence", ({
  skip
}) => {
  skip(!hasNumpy, "needs numpy");
  const work = path.join(dir, "delay");
  const stubs = path.join(work, "stubs");
  fs.mkdirSync(path.join(stubs, "scipy"), { recursive: true });
  for (const name of ["torch", "librosa", "scipy/__init__", "scipy/signal"])
    fs.writeFileSync(path.join(stubs, `${name}.py`), "");
  fs.appendFileSync(
    path.join(stubs, "torch.py"),
    "class cuda:\n    is_available = staticmethod(lambda: True)\n"
  );
  // the stem split must get plain samples: demucs' own reader keeps an MP3's silence
  fs.writeFileSync(
    path.join(stubs, "allin1.py"),
    `import numpy as np
def analyze(path, **_):
    tone = np.abs(np.fromfile(path, np.float32, offset=100)) > 0.1
    print(np.argmax(tone) / 44100, flush=True)
    raise RuntimeError("enough")
`
  );
  // silent until 0.5 s, with the tag that tells the encoder's silence, as LAME writes
  const mp3 = path.join(work, "song.mp3");
  const tone = "aevalsrc=if(gte(t\\,0.5)\\,0.5*sin(2*PI*1000*t)\\,0):s=44100:d=1";
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", tone, "-b:a", "192k", mp3]);
  const song = path.join(work, "song.json");
  fs.writeFileSync(song, JSON.stringify({ path: mp3, beats: [{ ms: 0 }, { ms: 500 }] }));
  const { stdout } = spawnSync(
    PYTHON,
    ["tools/show-gen/deep_analyse.py", song, path.join(work, "deep.json"), work],
    {
      env: { ...process.env, PYTHONPATH: stubs, PYTHONDONTWRITEBYTECODE: "1" },
      encoding: "utf8"
    }
  );
  expect(Math.abs(Number(stdout) - 0.5)).toBeLessThan(0.005);
});

const hasLibrosa = spawnSync(PYTHON, ["-c", "import librosa, scipy.signal"]).status === 0;
it.skipIf(!hasLibrosa)("music_facts.py passes its own checks", { timeout: 60_000 }, () => {
  execFileSync(PYTHON, ["tools/show-gen/music_facts.py"], { stdio: "pipe" });
});

it("deep_analyse.py splits a song the same way each time: demucs draws the same random shift", ({
  skip
}) => {
  skip(!hasNumpy, "needs numpy");
  const work = path.join(dir, "seeded");
  const stubs = path.join(work, "stubs");
  for (const folder of ["scipy", "demucs"])
    fs.mkdirSync(path.join(stubs, folder), { recursive: true });
  for (const name of ["torch", "librosa", "scipy/__init__", "scipy/signal", "demucs/__init__"])
    fs.writeFileSync(path.join(stubs, `${name}.py`), "");
  fs.appendFileSync(
    path.join(stubs, "torch.py"),
    "class cuda:\n    is_available = staticmethod(lambda: True)\n"
  );
  fs.writeFileSync(
    path.join(stubs, "demucs", "separate.py"),
    "import random, sys\nprint(sys.argv[1:], random.random(), flush=True)\n"
  );
  fs.writeFileSync(
    path.join(stubs, "allin1.py"),
    `import subprocess, sys
def analyze(*_, **__):
    subprocess.run([sys.executable, "-m", "demucs.separate", "--out", "x"], check=True)
    raise RuntimeError("enough")
`
  );
  const song = path.join(work, "song.json");
  fs.writeFileSync(
    song,
    JSON.stringify({ path: silence("seeded.wav"), beats: [{ ms: 0 }, { ms: 500 }] })
  );
  const split = () =>
    spawnSync(
      PYTHON,
      ["tools/show-gen/deep_analyse.py", song, path.join(work, "deep.json"), work],
      {
        env: { ...process.env, PYTHONPATH: stubs, PYTHONDONTWRITEBYTECODE: "1" },
        encoding: "utf8"
      }
    ).stdout;
  const first = split();
  expect(first).toMatch(/^\['--out', 'x'\] 0\.\d+/);
  expect(split()).toBe(first);
});

it("the report still checks the other songs when one's analysis was cut short", async () => {
  const work = path.join(dir, "report");
  const file = (name: string, text: string) => {
    const to = path.join(work, name);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, text);
    return to;
  };
  const catalog = file(
    "catalog.json",
    JSON.stringify({ effects: ["Solid"], fxdata: [""], paletteDefs: {} })
  );
  const shows = ["cut", "missing"].map((songId) => ({ songId, regions: [], reasons: [], by: "" }));
  file("cut/song.json", JSON.stringify({ beats: [{ ms: 0 }, { ms: 500 }] }));
  file("cut/deep.json", '{"stems": {"dru');
  const argv = process.argv;
  const print = vi.spyOn(console, "log").mockImplementation(() => {});
  process.argv = [argv[0], "light", "report", catalog, file("shows.json", JSON.stringify(shows))];
  process.argv.push(work, "0", "1");
  vi.resetModules(); // light.ts runs its command when loaded
  try {
    await import("../../tools/show-gen/light");
    const problem = "no analysis on this computer";
    expect(JSON.parse(print.mock.calls[0][0])).toEqual([
      { songId: "cut", by: "", problem },
      { songId: "missing", by: "", problem }
    ]);
  } finally {
    process.argv = argv;
    print.mockRestore();
  }
});

describe("show generator", () => {
  it("a drop's look grows and shrinks with the notes of the bass that leads it", () => {
    const phrases: [string, number][] = [
      ["intro", 8],
      ["up", 8],
      ["chorus", 16],
      ["outro", 8]
    ];
    const drop = (note?: (beat: number) => number) =>
      makeShow(phrases, 0, 0, undefined, undefined, undefined, undefined, note).find(
        (r) => r.label?.startsWith("Drop") && r.startMs === 64 * BEAT_MS
      )!;
    // two beats low, two beats high
    const { ix } = drop((beat) => (beat % 4 < 2 ? 36 : 43)).automation!;
    const at = (ms: number) => laneValue(ix as never, 8 * BEAT_MS + ms) as number; // after its landing
    expect(at(1.5 * BEAT_MS)).toBeGreaterThanOrEqual(at(0));
    expect(at(3 * BEAT_MS)).toBeGreaterThan(at(BEAT_MS) * 2);
    expect(at(4.5 * BEAT_MS)).toBe(at(0));
    expect(drop(() => 36).automation?.ix).toBeUndefined(); // one note: nothing to follow
    // a bass between the kicks: the size turns on the beats only, never between them
    const offBeat = drop((beat) => (beat % 1 < 0.6 ? 36 + 6 * (Math.floor(beat) % 2) : 50));
    expect(offBeat.automation!.ix!.length).toBeGreaterThan(8);
    for (const { t } of offBeat.automation!.ix!) expect(t % BEAT_MS).toBe(0);
  });

  it.each([
    [1, 166], // fills the whole strip: 65 % of full light at its end
    [0.5, 255]
  ])("a build whose look opens to %d of the strip ends at brightness %i", (light, end) => {
    const looks = { "Fest Bars Run": 0, "Fest Meter": { light } };
    const build = makeShow(
      [
        ["intro", 8],
        ["up", 8],
        ["chorus", 16],
        ["outro", 8]
      ],
      0,
      0,
      undefined,
      undefined,
      looks
    ).find((r) => r.label === "Build: Meter")!;
    const bri = build.automation!.bri!.map((k) => k.v);
    expect(bri[0]).toBeLessThan(end);
    expect(bri[bri.length - 1]).toBe(end);
  });

  it("a sung drop's look grows when the voice comes in, not before it", () => {
    const drop = 64 * BEAT_MS;
    const start = drop + 8 * BEAT_MS; // after the drop's landing
    const line = start + 6.5 * BEAT_MS + 100; // the voice starts between two half beats
    const { ix } = makeShow(
      [
        ["intro", 8],
        ["up", 8],
        ["chorus", 16],
        ["outro", 8]
      ],
      0,
      0,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      (ms) => (ms < start + 500 || (ms >= line && ms < line + 5000) ? 1 : 0)
    ).find((r) => r.label?.startsWith("Drop") && r.startMs === drop)!.automation!;
    const at = (ms: number) => laneValue(ix as never, ms - drop) as number;
    expect(at(line - 10)).toBe(at(line - 1000));
    expect(at(line)).toBeGreaterThan(at(line - 10) * 2);
    expect(ix!.length).toBeLessThan(12);
  });

  it("a drop lands at its look's full size though the voice comes in later (255244447 bar 58)", () => {
    const start = 64 * BEAT_MS;
    const line = start + 7 * BEAT_MS;
    const song: [string, number][] = [["intro", 8], ["up", 8], ["chorus", 16], ["outro", 8]]; // prettier-ignore
    const voice = (ms: number) => (ms >= line && ms < line + 5000 ? 1 : 0);
    const { ix } = makeShow(song, 0, 0, undefined, undefined, undefined, undefined, undefined, voice)
      .find((r) => r.label?.startsWith("Drop") && r.startMs === start)!.automation!; // prettier-ignore
    const at = (beat: number) => laneValue(ix as never, beat * BEAT_MS) as number;
    for (const beat of [0, 2, 3.9]) expect(at(beat)).toBe(128);
    expect(at(6.9)).toBeLessThan(90);
    expect(at(7.1)).toBeGreaterThan(128);
  });

  it.each([8, 9, 10])("a build of %i bars where nothing rises has no dark start", (bars) => {
    const show = makeShow(
      [
        ["intro", 8],
        ["up", bars, 4],
        ["down", 8]
      ],
      10
    );
    for (let b = 32; b < 32 + 4 * bars; b++) {
      const ms = (b + 0.5) * BEAT_MS;
      expect(show.some((r) => r.startMs <= ms && ms < r.endMs)).toBe(true);
    }
  });
  it("a verse rekordbox calls Up is no 28-bar build: only its last climb is one", () => {
    const show = makeShow(
      [
        ["intro", 8],
        ["up", 28],
        ["chorus", 16],
        ["outro", 8]
      ],
      10,
      0,
      (b) => Math.min(1, b / 144) // swelling from the start, as far as the drop
    );
    const builds = show.filter((r) => r.label?.startsWith("Build"));
    const beats = (r: Made) => (r.endMs - r.startMs) / BEAT_MS;
    expect(builds).toHaveLength(1);
    expect(beats(builds[0])).toBeGreaterThanOrEqual(12);
    expect(Math.max(...show.map(beats))).toBeLessThanOrEqual(64);
  });
  const starts = (show: Made[], label: string) =>
    show.filter((r) => r.label?.startsWith(label)).map((r) => r.startMs / BEAT_MS);
  it.each([-8, 1, 4, 8])(
    "a drop starts with the music when it comes %i beats after rekordbox's phrase",
    (late) => {
      const show = makeShow(
        [
          ["intro", 8],
          ["up", 8],
          ["chorus", 16],
          ["down", 8],
          ["chorus", 16],
          ["outro", 8]
        ],
        10,
        0,
        undefined,
        (b) => (b >= 64 + late && b < 128 + late) || (b >= 160 + late && b < 224 + late)
      );
      const drops = starts(show, "Drop");
      expect(Math.min(...drops)).toBe(64 + late);
      expect(drops).toContain(160 + late);
      expect(drops.filter((b) => b >= 128 + late && b < 160 + late)).toEqual([]);
    }
  );
  it("an Up with kick and bass in after a break is a drop, not a build", () => {
    const show = makeShow(
      [
        ["intro", 8],
        ["down", 8],
        ["up", 16],
        ["down", 8]
      ],
      10,
      0,
      undefined,
      (b) => b >= 64 && b < 128
    );
    expect(Math.min(...starts(show, "Drop"))).toBe(64);
    expect(starts(show, "Build")).toEqual([]);
  });
  it("kicks running on after the last drop are no build", () => {
    const show = makeShow(
      [
        ["intro", 8],
        ["up", 8],
        ["chorus", 16],
        ["chorus", 8],
        ["outro", 8]
      ],
      10,
      0,
      undefined,
      (b) => b >= 64 && b < 128
    );
    expect(starts(show, "Build").filter((b) => b >= 128)).toEqual([]);
  });
  it("phrases running past the last beat leave no empty regions", () => {
    const show = makeShow(
      [
        ["intro", 8],
        ["up", 8],
        ["chorus", 16],
        ["down", 4, 2],
        ["outro", 1]
      ],
      10,
      5
    );
    expect(show.filter((r) => r.endMs <= r.startMs)).toEqual([]);
  });
  it("an intro phrase rekordbox names later in the song keeps valid brightness", () => {
    const show = makeShow(
      [
        ["intro", 4],
        ["down", 8],
        ["chorus", 16],
        ["intro", 8],
        ["outro", 4]
      ],
      10
    );
    const values = show.flatMap((r) => (r.automation?.bri ?? []).map((k) => k.v));
    expect(Math.max(...values)).toBeLessThanOrEqual(255);
  });
  /** The looks of a 48-bar drop, one for each 16 bars (a copy has its original's). */
  const dropLooks = (looks: Looks) => {
    const show = makeShow(
      [
        ["intro", 8],
        ["up", 8],
        ["chorus", 16],
        ["chorus", 16],
        ["chorus", 16],
        ["outro", 8]
      ],
      10,
      0,
      undefined,
      undefined,
      looks
    );
    return [64, 128, 192].map((b) => {
      const at = show.find((r) => r.startMs <= b * BEAT_MS && b * BEAT_MS < r.endMs && !r.layer)!;
      return (show.find((r) => r.id === at.parentId) ?? at).label;
    });
  };
  it("a long drop's look changes every 16 bars, and comes back", () => {
    const [a, b, c] = dropLooks({ "Fest Bars Run": 0, "Fest Dots Orbit": 0 });
    expect(a).toMatch(/^Drop/);
    expect(b).not.toBe(a);
    expect(c).toBe(a);
  });
  it.each([
    ["the other way", 0, true],
    ["in swapped colors where it pulses", 1, false]
  ])("a drop goes on after 32 beats on the same effect, %s", (_, depth, back) => {
    const show = makeShow(
      [
        ["intro", 8],
        ["up", 8],
        ["chorus", 16],
        ["outro", 8]
      ],
      10,
      0,
      undefined,
      undefined,
      { "Fest Bars Run": { motion: 1, depth }, "Fest Dots Orbit": { motion: 1, depth } }
    );
    const [first, second] = [64, 96].map((b) =>
      show.find((r) => r.startMs === b * BEAT_MS && !r.layer)!
    );
    expect(first.label).toMatch(/^Drop/);
    expect(second.effect!.fxName).toBe(first.effect!.fxName);
    expect(first.effect!.dir).not.toBe(-1);
    expect(second.effect!.dir === -1).toBe(back);
    const swapped = JSON.stringify(second.effect!.col) !== JSON.stringify(first.effect!.col);
    expect(swapped).toBe(!back);
  });
  const within = (r: Made, from: number, to: number) =>
    r.startMs >= from * BEAT_MS && r.startMs < to * BEAT_MS;
  it("one bar rekordbox calls Up between two drops is a down bar, not a build with its lead-in", () => {
    const show = makeShow(
      [
        ["intro", 8],
        ["up", 8],
        ["chorus", 8],
        ["up", 1],
        ["chorus", 8],
        ["outro", 8]
      ],
      10
    );
    const labels = show.filter((r) => within(r, 96, 100)).map((r) => r.label);
    expect(labels).toHaveLength(1);
    expect(labels[0]).toMatch(/^Fill: (?!Strobe)/);
  });
  it("down bars in a row get one fill, not one each", () => {
    const show = makeShow(
      [
        ["intro", 8],
        ["up", 8],
        ["chorus", 16],
        ["outro", 8]
      ],
      10,
      0,
      undefined,
      (b) => b >= 64 && b < 128 && !(b >= 92 && b < 112)
    );
    const bars = show.filter((r) => within(r, 92, 112) && !r.layer);
    const label = (r: Made) => r.label || show.find((p) => p.id === r.parentId)!.label!;
    expect(bars.filter((r) => label(r).startsWith("Fill"))).toHaveLength(1);
  });
  it("a build with a short peak in it climbs once", () => {
    const show = makeShow(
      [
        ["intro", 8],
        ["up", 8],
        ["chorus", 4],
        ["up", 4],
        ["chorus", 16],
        ["outro", 8]
      ],
      10
    );
    expect(starts(show, "Build")).toHaveLength(1);
  });
  it("a build under a bed as loud from the start still opens from empty to full", () => {
    const show = makeShow(
      [
        ["intro", 8],
        ["up", 8],
        ["chorus", 16],
        ["outro", 8]
      ],
      10,
      0,
      (b) => Math.min(1, b / 64) // the lead grows, the whole bed (`sound`) does not
    );
    const { ix } = show.find((r) => r.label?.startsWith("Build"))!.automation!;
    expect(ix![0].v).toBeLessThan(50);
    expect(ix!.at(-1)!.v).toBeGreaterThan(200);
  });
  it("Stripes get thicker over a build, from nearly dark to full, whatever the riser does (142671348 bar 60)", () => {
    const build = makeShow(
      [
        ["intro", 8],
        ["up", 8],
        ["chorus", 16],
        ["outro", 8]
      ],
      10,
      0,
      (b) => Math.min(1, b / 64),
      undefined,
      { "Fest Bars Run": 0, "Fest Ends": { motion: 0 }, "Fest Stripes": { motion: 0 } },
      { sound: (ms) => (ms < 56 * BEAT_MS ? 0.3 : 1) }
    ).find((r) => r.label === "Build: Stripes")!;
    const { c1, ix } = build.automation!;
    expect(ix).toBeUndefined();
    expect(c1!.map((k) => k.v)).toEqual([10, 255]);
  });
  it("drums running on into the outro are no build", () => {
    const show = makeShow(
      [
        ["intro", 8],
        ["up", 8],
        ["chorus", 8],
        ["down", 8],
        ["up", 8],
        ["outro", 8]
      ],
      10,
      0,
      undefined,
      undefined,
      undefined,
      { drums: (b) => ((b >= 64 && b < 96) || b >= 128 ? 1 : 0.2) }
    );
    expect(starts(show, "Build").filter((b) => b >= 128)).toEqual([]);
  });
  it("a breakdown of kicks alone pulses with them, it does not follow the silent synths", () => {
    const show = makeShow(
      [
        ["intro", 8],
        ["up", 8],
        ["chorus", 8],
        ["down", 8],
        ["outro", 8]
      ],
      10,
      0,
      () => 0,
      undefined,
      { "Fest Bars Pulse": 0 },
      { drums: (b) => (b >= 64 ? 1 : 0.2) }
    );
    expect(show.find((r) => r.startMs === 96 * BEAT_MS)!.label).toMatch(/^Kick pulse/);
  });
  it("a drop whose bass is only just softer stays a drop", () => {
    const show = makeShow(
      [
        ["intro", 8],
        ["up", 8],
        ["chorus", 8],
        ["chorus", 8],
        ["outro", 8]
      ],
      10,
      0,
      undefined,
      undefined,
      undefined,
      { bass: (b) => (b < 64 ? 0.2 : b < 96 || b % 16 >= 12 ? 0.95 : 0.84) }
    );
    expect(starts(show, "Rise")).toEqual([]);
  });
  const breakLook = (looks: Record<string, number>) =>
    makeShow(
      [
        ["intro", 8],
        ["down", 8],
        ["up", 8],
        ["chorus", 8],
        ["outro", 8]
      ],
      10,
      0,
      undefined,
      undefined,
      looks
    ).find((r) => r.label?.startsWith("Break"))!.effect!;
  it("Sparkle Base as a break's own look keeps its base glow", () => {
    expect(breakLook({ "Fest Sparkle Base": 0 }).c2).toBeGreaterThan(0);
  });
  it("Beat Dynamic's random hues are no break look", () => {
    expect(breakLook({ "Beat Dynamic": 0, "Fest Plasma": 0 }).fxName).toBe("Fest Plasma");
    expect(breakLook({ "Fest Plasma": 0, "Beat Dynamic": 0 }).fxName).toBe("Fest Plasma");
  });
  it("a look that blinks the strip several times a beat is no drop look", () => {
    const looks = dropLooks({ "Fest Bars Run": 0, "Fest Beams Sway": 4, "Fest Dots Swing": 4 });
    expect(new Set(looks)).toEqual(new Set(["Drop: Bars Run"]));
  });
  it("a look that hardly changes on the strip is no drop look", () => {
    const still = { swing: 0.2 };
    const looks = dropLooks({
      "Fest Bars Run": 0,
      "Fest Beams Sway": still,
      "Fest Dots Swing": still
    });
    expect(new Set(looks)).toEqual(new Set(["Drop: Bars Run"]));
  });
  it.each([
    ["8 bars and a down bar goes on, varied: the bar does not make it new", [8], [0, 0]],
    ["3 bars and a down bar goes back to the first part's: they sound alike", [16, 3], [0, 1, 0]]
  ])("a drop's look on for %s", (_, choruses, looks) => {
    const show = makeShow(
      [
        ["intro", 8],
        ["up", 8],
        ...choruses.map((bars): [string, number] => ["chorus", bars]),
        ["up", 1],
        ["chorus", 8],
        ["outro", 8]
      ],
      10,
      0,
      undefined,
      undefined,
      { "Fest Bars Run": 0, "Fest Dots Orbit": 0 }
    );
    const label = (b: number) => {
      const at = show.find((r) => r.startMs === b * BEAT_MS && !r.layer)!;
      return (show.find((r) => r.id === at.parentId) ?? at).label;
    };
    const starts = choruses.map((_, i) => 64 + 4 * choruses.slice(0, i).reduce((a, n) => a + n, 0));
    const after = 68 + 4 * choruses.reduce((sum, bars) => sum + bars, 0);
    const labels = [...starts, after].map(label);
    expect(labels[0]).toMatch(/^Drop/);
    const kinds = [...new Set(labels)];
    expect(labels.map((l) => kinds.indexOf(l))).toEqual(looks);
    const last = show.find((r) => r.startMs === after * BEAT_MS && !r.layer)!;
    expect(last.effect?.dir === -1).toBe(choruses.length === 1);
  });
  it("a look drawn from noise never runs backwards in a drop, another may", () => {
    const back = (name: string) =>
      makeShow(
        [
          ["intro", 8],
          ["up", 8],
          ["chorus", 32],
          ["outro", 8]
        ],
        10,
        0,
        undefined,
        undefined,
        { [name]: 0 }
      ).some((r) => r.label?.startsWith("Drop") && r.effect?.dir === -1);
    expect(back("Fest Bars Run")).toBe(true);
    expect(back("Fest Aurora")).toBe(false);
  });
  it("a break right after another one swaps its colors", () => {
    const show = makeShow(
      [
        ["intro", 8],
        ["up", 8],
        ["chorus", 8],
        ["down", 8],
        ["down", 8],
        ["outro", 8]
      ],
      10
    );
    const colors = [96, 128].map(
      (b) =>
        show.find((r) => r.startMs === b * BEAT_MS && r.label?.startsWith("Break"))?.effect?.col
    );
    expect(colors[0]).toBeDefined();
    expect(colors[1]).toBeDefined();
    expect(colors[1]).not.toEqual(colors[0]);
  });
});

describe("timing check", () => {
  // one bar of a look dark on the beat and brightest halfway to the next, a kick on every beat,
  // the region's edges rounded to 3 decimals as make_show.py's place() writes them
  const offBeat = async (shiftMs: number, stretch = 1) => {
    const name = "Beat Breathe";
    const file = path.join(dir, "look.json");
    const catalog = { effects: ["Solid", name], fxdata: ["", ""], paletteDefs: {} };
    fs.writeFileSync(file, JSON.stringify(catalog));
    // light.ts runs its command when loaded
    const argv = process.argv;
    process.argv = [argv[0], "light", "profiles", file, path.join(dir, "look-out.json")];
    const { timingCheck } = await import("../../tools/show-gen/light");
    process.argv = argv;
    const beats = Array.from({ length: 12 }, (_, b) => {
      const late = Math.max(0, b - 2); // from the third beat on they may be longer
      return 1000 + shiftMs + (b - late + late * stretch) * BEAT_MS;
    });
    const tempo = tempoOf({
      bpm: 60000 / BEAT_MS,
      beats: beats.map((offsetMs) => ({ offsetMs })),
      encoderDelayMs: 0
    });
    const ms = (b: number) => Math.round(beats[b] * 1000) / 1000;
    const effect = { fx: 1, fxName: name, sx: 200, ix: 128, c1: 128, c2: 128, c3: 16, pal: 0 };
    const region = {
      id: "a",
      songId: "1",
      label: "Drop: Breathe",
      startMs: ms(4),
      endMs: ms(8),
      effect: {
        ...effect,
        clock: true,
        period: 1,
        o1: false,
        o2: false,
        o3: false,
        col: [
          [255, 0, 0],
          [0, 0, 0],
          [0, 0, 0]
        ]
      }
    };
    const deep = {
      stems: {},
      bands: {},
      facts: { hits: { kick: Array.from({ length: 48 }, (_, s) => (s % 4 ? 0 : 1)) } }
    };
    return timingCheck(catalog as never, beats, [region] as never, [], deep, tempo).summary
      .offBeatLooks;
  };

  it("control: finds a one-bar look off the beat on a grid of whole ms", async () => {
    expect(await offBeat(0)).toBe(1);
  });
  it("finds the same look when the region's start was rounded up past its beat", async () => {
    expect(await offBeat(0.938775510204)).toBe(1);
  });
  it("finds it in a song whose tempo changes: the look follows the beats there", async () => {
    expect(await offBeat(0, 1.25)).toBe(1);
  });
});

it("the profiles tell a still wall from a look that moves, in color", async () => {
  const file = path.join(dir, "walls.json");
  const out = path.join(dir, "walls-out.json");
  const effects = ["Solid", "Fest Glow", "Fest Bars", "Beat Chase"];
  const glow = "Rate,Depth,Flicker,Color shift;Fx,Bg;!;1;sx=200,ix=96,c1=48,c2=0"; // as in the firmware
  fs.writeFileSync(
    file,
    JSON.stringify({ effects, fxdata: ["", glow, "", ",Width;!,!,!;!"], paletteDefs: {} })
  );
  const argv = process.argv;
  process.argv = [argv[0], "light", "profiles", file, out];
  vi.resetModules(); // light.ts runs its command when loaded
  await import("../../tools/show-gen/light");
  process.argv = argv;
  const stock = (name: string) => JSON.parse(fs.readFileSync(out, "utf8"))[name].stock;
  expect(stock("Fest Glow").swing).toBeLessThan(0.4);
  expect(stock("Fest Bars").swing).toBeGreaterThan(0.4);
  // its third color lights as many LEDs again
  expect(stock("Beat Chase").both).toBeCloseTo(2 * stock("Beat Chase").light, 1);
});
