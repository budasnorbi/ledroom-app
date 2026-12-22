import { insertTrack, takenIds, visibleRows } from "@render/utils/set-order";
import { describe, expect, it } from "vitest";

describe("insertTrack", () => {
  it("adds at the end without a picked track", () => {
    expect(insertTrack(["a", "b"], null, "x")).toEqual(["a", "b", "x"]);
  });
  it("goes right after the picked track", () => {
    expect(insertTrack(["a", "b", "c"], "a", "x")).toEqual(["a", "x", "b", "c"]);
    expect(insertTrack(["a", "b", "c"], "c", "x")).toEqual(["a", "b", "c", "x"]);
  });
  it("adds at the end when the picked track is no longer in the set", () => {
    expect(insertTrack(["a", "b"], "gone", "x")).toEqual(["a", "b", "x"]);
  });
});

describe("visibleRows", () => {
  const byId = new Map([
    ["a", "Track A"],
    ["b", "Track B"],
    ["c", "Track C"]
  ]);

  it("keeps every row with its own position when the library knows all ids", () => {
    expect(visibleRows(["a", "b", "c"], byId)).toEqual({
      rows: ["Track A", "Track B", "Track C"],
      positions: [0, 1, 2]
    });
  });
  it("skips ids the library lost and keeps the positions of the rest", () => {
    expect(visibleRows(["a", "gone", "b", "c"], byId)).toEqual({
      rows: ["Track A", "Track B", "Track C"],
      positions: [0, 2, 3]
    });
  });
  it("removes the row the user sees, not the one before it", () => {
    const ids = ["a", "gone", "b", "c"];
    const { rows, positions } = visibleRows(ids, byId);
    const last = rows.length - 1;
    expect(ids.filter((_, j) => j !== positions[last])).toEqual(["a", "gone", "b"]);
  });
});

describe("takenIds", () => {
  const t = (id: string, title: string, artist: string | null = "A") => ({ id, title, artist });
  it("takes the set's ids and other copies of the same song", () => {
    const library = [t("1", "Houdini"), t("2", "houdini"), t("3", "Houdini", "B"), t("4", "Other")];
    expect([...takenIds(["1", "gone"], library)].sort()).toEqual(["1", "2", "gone"]);
  });
});
