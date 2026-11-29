import { keyRelation, parseKey, toCamelot } from "@backend/nest/features/set-builder/camelot";
import { parseEnergy, trackEnergy } from "@backend/nest/features/set-builder/energy";
import { bpmDistance, recommend } from "@backend/nest/features/set-builder/recommend";
import type {
  LibraryTrack,
  RecommendOptions
} from "@backend/nest/features/set-builder/set-builder.schemas";
import { describe, expect, it } from "vitest";

const track = (id: string, p: Partial<LibraryTrack> = {}): LibraryTrack => ({
  id,
  title: id,
  artist: null,
  genre: null,
  bpm: 128,
  key: "8A",
  camelot: "8A",
  energy: 7,
  phases: [],
  lengthS: 300,
  mix: null,
  rating: null,
  filePath: `D:\\Music\\${id}.mp3`,
  url: `audio:///${id}`,
  imageUrl: null,
  ...p
});

const opts = (p: Partial<RecommendOptions> = {}): RecommendOptions => ({
  lastId: "last",
  criteria: { bpm: true, key: true, energy: true },
  nextId: null,
  bpmTolerancePct: 4,
  scenario: "normal",
  phases: [],
  targetEnergy: null,
  rampTargetBpm: null,
  rampStepBpm: 2,
  excludeIds: [],
  limit: 50,
  ...p
});

const ids = (r: { track: LibraryTrack }[]) => r.map((x) => x.track.id);

describe("Camelot keys", () => {
  it("reads Camelot, Open Key and classic notation", () => {
    expect(toCamelot("8A")).toBe("8A");
    expect(toCamelot("08b")).toBe("8B");
    expect(toCamelot("1m")).toBe("8A");
    expect(toCamelot("6d")).toBe("1B");
    expect(toCamelot("Am")).toBe("8A");
    expect(toCamelot("A minor")).toBe("8A");
    expect(toCamelot("C")).toBe("8B");
    expect(toCamelot("F#m")).toBe("11A");
    expect(toCamelot("Gbm")).toBe("11A");
    expect(toCamelot("Db")).toBe("3B");
    expect(toCamelot("Bb")).toBe("6B");
    expect(toCamelot("Abm")).toBe("1A");
    expect(toCamelot("")).toBeNull();
    expect(toCamelot("13A")).toBeNull();
  });

  it("rates the harmonic moves", () => {
    const k = (s: string) => parseKey(s)!;
    expect(keyRelation(k("8A"), k("8A")).move).toBe("same");
    expect(keyRelation(k("8A"), k("9A")).move).toBe("up1");
    expect(keyRelation(k("12A"), k("1A")).move).toBe("up1");
    expect(keyRelation(k("1A"), k("12A")).move).toBe("down1");
    expect(keyRelation(k("8A"), k("8B")).move).toBe("relative");
    expect(keyRelation(k("8A"), k("9B")).move).toBe("diagonal");
    expect(keyRelation(k("8A"), k("10A")).move).toBe("up2");
    expect(keyRelation(k("8A"), k("3A")).move).toBe("semitone-up");
    expect(keyRelation(k("8A"), k("2B")).move).toBe("clash");
    expect(keyRelation(k("8A"), k("2B")).score).toBe(0);
  });
});

describe("parseEnergy (MIK energy in the rekordbox comment)", () => {
  it("takes a bare 1-10 or 'Energy N'", () => {
    expect(parseEnergy("7")).toBe(7);
    expect(parseEnergy(" 10 ")).toBe(10);
    expect(parseEnergy("8A - Energy 6")).toBe(6);
  });
  it("ignores other comments", () => {
    expect(parseEnergy("")).toBeNull();
    expect(parseEnergy(null)).toBeNull();
    expect(parseEnergy("0")).toBeNull();
    expect(parseEnergy("11")).toBeNull();
    expect(parseEnergy("130 Cm")).toBeNull();
    expect(parseEnergy("4-Floor / Breaks Kit (B-4)")).toBeNull();
    expect(parseEnergy("https://www.youtube.com/watch?v=7O9xl3HYqU0")).toBeNull();
  });
});

describe("trackEnergy (comment first, then the label tag)", () => {
  it("falls back to 'Energy N' in the label", () => {
    expect(trackEnergy("8", "Energy 3")).toBe(8);
    expect(trackEnergy(null, "Energy 3")).toBe(3);
    expect(trackEnergy("130 Cm", "energy 10")).toBe(10);
  });
  it("ignores a label without the 'Energy N' form", () => {
    expect(trackEnergy(null, "7")).toBeNull();
    expect(trackEnergy(null, "Drumcode")).toBeNull();
    expect(trackEnergy(null, null)).toBeNull();
  });
});

describe("bpmDistance", () => {
  it("counts half and double time", () => {
    expect(bpmDistance(128, 128).pct).toBe(0);
    expect(bpmDistance(140, 70)).toEqual({ pct: 0, factor: 2 });
    expect(bpmDistance(70, 140)).toEqual({ pct: 0, factor: 0.5 });
  });
});

describe("recommend", () => {
  const last = track("last", { bpm: 128, camelot: "8A", energy: 7, phases: ["building"] });

  it("returns nothing without a last track", () => {
    expect(recommend(null, [track("a")], opts())).toEqual([]);
  });

  it("leaves out the last track, the set's tracks, clashes and tempos out of range", () => {
    const lib = [
      last,
      track("ok"),
      track("inSet"),
      track("clash", { camelot: "2B" }),
      track("fast", { bpm: 140 })
    ];
    expect(ids(recommend(last, lib, opts({ excludeIds: ["inSet"] })))).toEqual(["ok"]);
  });

  it("drops a filter when its criterion is switched off", () => {
    const lib = [track("clash", { camelot: "2B" }), track("fast", { bpm: 140 })];
    const r = recommend(last, lib, opts({ criteria: { bpm: false, key: false, energy: true } }));
    expect(ids(r).sort()).toEqual(["clash", "fast"]);
  });

  it("ranks the closer match first", () => {
    const lib = [
      track("far", { bpm: 132, camelot: "10A", energy: 4 }),
      track("near", { bpm: 128, camelot: "8A", energy: 7 })
    ];
    expect(ids(recommend(last, lib, opts()))[0]).toBe("near");
  });

  it("steers energy by the target curve", () => {
    const lib = [track("e7", { energy: 7 }), track("e9", { energy: 9 })];
    expect(ids(recommend(last, lib, opts({ targetEnergy: 9 })))[0]).toBe("e9");
  });

  it("energy up / down only keep tracks above / below the last", () => {
    const lib = [
      track("e5", { energy: 5 }),
      track("e7", { energy: 7 }),
      track("e8", { energy: 8 })
    ];
    expect(ids(recommend(last, lib, opts({ scenario: "energy-up" })))).toEqual(["e8"]);
    expect(ids(recommend(last, lib, opts({ scenario: "energy-down" })))).toEqual(["e5"]);
  });

  it("surprise jumps only into the Hard playlist, key clashes allowed", () => {
    const lib = [
      track("peak", { energy: 9, phases: ["peak"] }),
      track("hard", { energy: 9, camelot: "2B", bpm: 133, phases: ["hard"] })
    ];
    expect(ids(recommend(last, lib, opts({ scenario: "surprise-hard" })))).toEqual(["hard"]);
  });

  it("key power moves keep only lifting moves", () => {
    const lib = [
      track("same", { camelot: "8A" }),
      track("plus2", { camelot: "10A" }),
      track("minus1", { camelot: "7A" })
    ];
    expect(ids(recommend(last, lib, opts({ scenario: "key-jump" })))).toEqual(["plus2"]);
  });

  it("BPM ramp moves the tempo target one step toward the goal", () => {
    const lib = [track("b128", { bpm: 128 }), track("b130", { bpm: 130 })];
    const r = recommend(
      last,
      lib,
      opts({ scenario: "bpm-ramp", rampTargetBpm: 140, rampStepBpm: 2, bpmTolerancePct: 1 })
    );
    expect(ids(r)).toEqual(["b130"]);
  });

  it("suggests only from the picked phase playlists; the surprise still jumps into Hard", () => {
    const lib = [
      track("warm", { phases: ["warmup"] }),
      track("build", { phases: ["building"] }),
      track("peak", { phases: ["peak", "hard"], energy: 9 }),
      track("none")
    ];
    expect(ids(recommend(last, lib, opts({ phases: ["peak"] })))).toEqual(["peak"]);
    expect(ids(recommend(last, lib, opts({ phases: ["warmup", "building"] }))).sort()).toEqual([
      "build",
      "warm"
    ]);
    expect(ids(recommend(last, lib, opts())).sort()).toEqual(["build", "none", "peak", "warm"]);
    expect(
      ids(recommend(last, lib, opts({ phases: ["warmup"], scenario: "surprise-hard" })))
    ).toEqual(["peak"]);
  });

  it("between two tracks, prefers what also leads into the next one, filtering nothing out", () => {
    const next = track("next", { camelot: "10A", bpm: 130 });
    const lib = [
      track("same", { camelot: "8A", bpm: 128 }),
      track("bridge", { camelot: "9A", bpm: 129 }),
      next
    ];
    // at the end of the set the same key wins
    expect(ids(recommend(last, lib, opts()))).toEqual(["same", "bridge", "next"]);
    const r = recommend(last, lib, opts({ nextId: "next" }), next);
    // inserted before "next": the +1 step that also goes +1 into it wins; "next" itself is out
    expect(ids(r)).toEqual(["bridge", "same"]);
    expect(r[0].reasons).toContainEqual({
      kind: "next",
      label: "then 9A→10A +1, 129→130 BPM",
      good: true
    });
  });

  it("marks a candidate that hands over badly to the next track", () => {
    const next = track("next", { camelot: "3B", bpm: 140 });
    const r = recommend(last, [track("c", { camelot: "8A", bpm: 128 })], opts(), next);
    expect(r[0].reasons.find((x) => x.kind === "next")).toMatchObject({ good: false });
  });
});
