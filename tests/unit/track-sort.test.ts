import {
  compatibleKeys,
  energyMoveKeys,
  relatedKeys
} from "@backend/nest/features/set-builder/camelot";
import type { LibraryTrack } from "@backend/nest/features/set-builder/set-builder.schemas";
import { camelotRank, nextSort, sortTracks, type TrackSort } from "@render/utils/track-sort";
import { describe, expect, it } from "vitest";

const track = (id: string, p: Partial<LibraryTrack> = {}): LibraryTrack => ({
  id,
  title: id,
  artist: null,
  genre: null,
  bpm: 128,
  key: null,
  camelot: null,
  energy: null,
  phases: [],
  lengthS: null,
  mix: null,
  rating: null,
  filePath: "",
  url: "",
  imageUrl: null,
  ...p
});

const order = (tracks: LibraryTrack[], sort: TrackSort) =>
  sortTracks(tracks, (t) => t, sort).map((t) => t.id);

describe("sortTracks", () => {
  const tracks = [
    track("c", { bpm: 130, energy: 6, camelot: "10A" }),
    track("a", { bpm: 124, energy: 8, camelot: "1B" }),
    track("d", { bpm: null, energy: null, camelot: null }),
    track("b", { bpm: 128, energy: 7, camelot: "1A" })
  ];

  it("sorts by BPM, energy and key, both ways, missing values last either way", () => {
    expect(order(tracks, { by: "bpm", desc: false })).toEqual(["a", "b", "c", "d"]);
    expect(order(tracks, { by: "bpm", desc: true })).toEqual(["c", "b", "a", "d"]);
    expect(order(tracks, { by: "energy", desc: false })).toEqual(["c", "b", "a", "d"]);
    expect(order(tracks, { by: "energy", desc: true })).toEqual(["a", "b", "c", "d"]);
    expect(order(tracks, { by: "key", desc: false })).toEqual(["b", "a", "c", "d"]);
    expect(order(tracks, { by: "key", desc: true })).toEqual(["c", "a", "b", "d"]);
  });

  it("breaks ties by title, then keeps the list's order", () => {
    const t = [
      track("2", { title: "Same", energy: 7 }),
      track("1", { title: "Same", energy: 7 }),
      track("0", { title: "Earlier", energy: 7 })
    ];
    expect(order(t, { by: "energy", desc: true })).toEqual(["0", "2", "1"]);
  });

  it("keeps (or reverses) the list's own order by default, without touching the input", () => {
    const input = [...tracks];
    expect(order(input, { by: "default", desc: false })).toEqual(["c", "a", "d", "b"]);
    expect(order(input, { by: "default", desc: true })).toEqual(["b", "d", "a", "c"]);
    expect(input.map((t) => t.id)).toEqual(["c", "a", "d", "b"]);
  });

  it("sorts wrapped items (recommendations) by their track", () => {
    const recs = tracks.map((t, i) => ({ track: t, score: i }));
    expect(
      sortTracks(recs, (r) => r.track, { by: "bpm", desc: false }).map((r) => r.score)
    ).toEqual([1, 3, 0, 2]);
  });
});

describe("camelotRank", () => {
  it("runs 1A, 1B, 2A … 12B, any notation", () => {
    expect(camelotRank("1A")! < camelotRank("1B")!).toBe(true);
    expect(camelotRank("1B")! < camelotRank("2A")!).toBe(true);
    expect(camelotRank("12B")! > camelotRank("11B")!).toBe(true);
    expect(camelotRank("Am")).toBe(camelotRank("8A"));
    expect(camelotRank(null)).toBeNull();
  });
});

describe("nextSort (clicking a sort button)", () => {
  it("ascending, then descending, then back to the list's order", () => {
    let s: TrackSort = { by: "default", desc: false };
    s = nextSort(s, "bpm");
    expect(s).toEqual({ by: "bpm", desc: false });
    s = nextSort(s, "bpm");
    expect(s).toEqual({ by: "bpm", desc: true });
    s = nextSort(s, "bpm");
    expect(s).toEqual({ by: "default", desc: false });
  });
  it("a different column starts ascending", () => {
    expect(nextSort({ by: "bpm", desc: true }, "key")).toEqual({ by: "key", desc: false });
  });
});

describe("compatibleKeys", () => {
  it("is the key, its neighbours and its relative, wrapping around the wheel", () => {
    expect(compatibleKeys("8A")).toEqual(["8A", "7A", "9A", "8B"]);
    expect(compatibleKeys("12B")).toEqual(["12B", "11B", "1B", "12A"]);
    expect(compatibleKeys("1A")).toEqual(["1A", "12A", "2A", "1B"]);
    expect(compatibleKeys("Am")).toEqual(["8A", "7A", "9A", "8B"]);
    expect(compatibleKeys("nonsense")).toEqual([]);
  });
});

describe("energyMoveKeys / relatedKeys", () => {
  it("are the keys a +2 / +7 / −2 / −7 or diagonal move away", () => {
    // 8A: +2 boost 10A, +7 (a semitone up) 3A, −2 6A, −7 1A, diagonal 9B
    expect(energyMoveKeys("8A")).toEqual(["10A", "3A", "6A", "1A", "9B"]);
    // majors go diagonal the other way: 8B → 7A
    expect(energyMoveKeys("8B")).toEqual(["10B", "3B", "6B", "1B", "7A"]);
    expect(energyMoveKeys("12A")).toEqual(["2A", "7A", "10A", "5A", "1B"]);
    expect(energyMoveKeys("x")).toEqual([]);
  });

  it("names every move away from a key, the clashes left out", () => {
    const related = relatedKeys("8A");
    expect(related).toHaveLength(9);
    expect(related.find((k) => k.key === "10A")!.relation.label).toBe("8A→10A +2 boost");
    expect(related.some((k) => k.key === "5B")).toBe(false);
  });
});
