import { execFileSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { tempoOf } from "@backend/nest/features/led/tempo";
import { afterAll, describe, expect, it } from "vitest";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "show-gen-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

type Key = { t: number; v: number };
type Made = {
  id: string;
  parentId?: string;
  layer?: number;
  startMs: number;
  endMs: number;
  label?: string;
  automation?: { bri?: Key[] };
};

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
  /** Main looks: how often each blinks over a cycle (light.ts). */
  looks: Record<string, number> = { "Fest Bars Run": 0 }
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
  execFileSync("python", [
    "tools/show-gen/make_show.py",
    file("song.json", {
      id: "1",
      decodedS: (n * BEAT_MS) / 1000,
      beats: Array.from({ length: n }, (_, b) => ({ ms: b * BEAT_MS, bar: (b % 4) + 1 })),
      structure: { gap: new Array(n).fill(false) },
      phrases: { mood: "high", phrases: cut },
      cues: []
    }),
    file("deep.json", {
      allin1: { segments: [] },
      bands: { low: per(1, 0.3), mid: per(1, 0.5), high: per(1, 0.3) },
      stems: {
        vocals: per(0, 0),
        drums: per(1, 0.2),
        bass: per(1, 0.2),
        other: Array.from({ length: n }, (_, b) => other(b))
      },
      facts: {
        hits: {
          kick: hits([0, 4, 8, 12]),
          snare: hits([]),
          hat: hits([]),
          bass: hits([0, 6]),
          lead: hits([])
        },
        gridOffsetMs,
        melody: new Array(n).fill(null),
        voice: curve,
        sound: curve,
        stemDb: { vocals: -60, drums: 0, bass: 0, other: -40 },
        energy: { tempo: 120 }
      }
    }),
    file("catalog.json", {
      effects: ["Solid", ...POOL, ...Object.keys(looks)],
      fxdata: new Array(1 + POOL.length + Object.keys(looks).length).fill("")
    }),
    "strip",
    out,
    file("used.json", {}),
    file(
      "profiles.json",
      Object.fromEntries(
        Object.entries(looks).map(([name, blinks]) => [
          name,
          Object.fromEntries(
            ["stock", "copies", "wide", "full", "tuned"].map((v) => [
              v,
              { light: 0.6, motion: 1, depth: 0, peak: 0, blinks }
            ])
          )
        ])
      )
    )
  ]);
  return JSON.parse(fs.readFileSync(out, "utf8")).regions;
}

describe("show generator", () => {
  // ms after the drop's start of its white hits
  const hitsIn = (offset: number) => {
    const drop = makeShow(
      [
        ["intro", 8],
        ["up", 8],
        ["chorus", 16],
        ["outro", 8]
      ],
      offset
    );
    const hit = drop.find((r) => r.label?.startsWith("Hit") && r.startMs === 64 * BEAT_MS)!;
    return hit.automation!.bri!.filter((k) => k.v > 0).map((k) => k.t);
  };

  it("control: a drop's first note flashes when the kicks sit 10 ms after the grid", () => {
    expect(hitsIn(10).slice(0, 2)).toEqual([10, 760]);
  });
  it("a drop's first note flashes when the kicks sit exactly on the grid", () => {
    expect(hitsIn(0)[0]).toBeLessThan(50);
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
  /** The looks of a 32-bar drop's first beats of each 8 bars (a copy has its original's). */
  const dropLooks = (looks: Record<string, number>) => {
    const show = makeShow(
      [
        ["intro", 8],
        ["up", 8],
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
    return [64, 96, 128, 160].map((b) => {
      const at = show.find((r) => r.startMs === b * BEAT_MS && !r.layer)!;
      return (show.find((r) => r.id === at.parentId) ?? at).label;
    });
  };
  it("a long drop's look changes every 8 bars, and comes back", () => {
    const [a, b, ...rest] = dropLooks({ "Fest Bars Run": 0, "Fest Dots Orbit": 0 });
    expect(a).not.toBe(b);
    expect(rest).toEqual([a, b]);
  });
  it("a look that blinks the strip several times a beat is no drop look", () => {
    const looks = dropLooks({ "Fest Bars Run": 0, "Fest Beams Sway": 4, "Fest Dots Swing": 4 });
    expect(new Set(looks)).toEqual(new Set(["Drop: Bars Run"]));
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
