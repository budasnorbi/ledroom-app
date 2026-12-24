import type { Region } from "@backend/nest/features/led/led.types";
import { clashes, freeLayer, packLayers } from "@render/utils/region-clash";
import { linkTo, unlinkAllCopies } from "@render/utils/region-link-actions";
import { describe, expect, it } from "vitest";

const region = (id: string, startMs: number, endMs: number): Region => ({
  id,
  songId: "s",
  label: id,
  startMs,
  endMs,
  effect: {
    fx: 0,
    sx: 0,
    ix: 0,
    c1: 0,
    c2: 0,
    c3: 0,
    o1: false,
    o2: false,
    o3: false,
    pal: 0,
    col: [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0]
    ]
  }
});

const byId = (...rs: Region[]) => Object.fromEntries(rs.map((r) => [r.id, r]));

describe("clashes", () => {
  const regions = byId(region("a", 0, 1000), region("b", 2000, 3000));
  it("finds an overlap on the same layer", () => {
    expect(clashes(regions, { ...region("x", 900, 1500) })).toBe(true);
  });
  it("allows touching regions and other layers", () => {
    expect(clashes(regions, region("x", 1000, 2000))).toBe(false);
    expect(clashes(regions, { ...region("x", 500, 600), layer: 1 })).toBe(false);
  });
  it("allows touching regions whose times are off by float rounding", () => {
    // ms from seconds * 1000 (wavesurfer) rarely land exactly on a neighbour's edge
    expect(clashes(regions, region("x", 999.9999999, 2000.0000001))).toBe(false);
    expect(clashes(regions, region("x", 1000 - 0.4, 2000 + 0.4))).toBe(false);
    // whole-ms rounding of a copy's times: a millisecond over the neighbour
    expect(clashes(regions, region("x", 999, 2001))).toBe(false);
    expect(clashes(regions, region("x", 990, 2000))).toBe(true);
  });
  it("ignores the region itself", () => {
    expect(clashes(regions, region("a", 0, 1200))).toBe(false);
  });
});

describe("freeLayer (regions over each other)", () => {
  it("takes no layer below the floor (a pasted copy stays above the one under it)", () => {
    expect(freeLayer({}, region("x", 0, 1000), 1)).toBe(1);
    const taken = { a: { ...region("a", 0, 1000), layer: 1 } };
    expect(freeLayer(taken, region("x", 0, 1000), 1)).toBe(2);
  });

  const regions = byId(region("a", 0, 1000), region("b", 1000, 3000));
  it("keeps a free region on its layer", () => {
    expect(freeLayer(regions, region("x", 4000, 5000))).toBe(0);
    expect(freeLayer(regions, { ...region("x", 4000, 5000), layer: 2 })).toBe(2);
  });
  it("puts a region over another one on the lowest free layer", () => {
    expect(freeLayer(regions, region("x", 500, 1500))).toBe(1);
    const stacked = { ...regions, y: { ...region("y", 0, 2000), layer: 1 } };
    expect(freeLayer(stacked, region("x", 500, 1500))).toBe(2);
  });
  it("moves regions that overlap nothing down to the base lane", () => {
    const moved = packLayers({
      ...regions,
      x: { ...region("x", 4000, 5000), layer: 1 },
      y: { ...region("y", 500, 1500), layer: 2 }
    });
    // x overlaps nothing; y overlaps a and b, so it goes to the first upper lane only
    expect(moved.map((r) => [r.id, r.layer])).toEqual([
      ["x", undefined],
      ["y", 1]
    ]);
  });
  it("keeps a region above the one it overlaps and never moves one up", () => {
    const stacked = { ...regions, y: { ...region("y", 0, 2000), layer: 1 } };
    expect(packLayers(stacked)).toEqual([]);
  });
  it("leaves a Darken region on its layer, though it overlaps nothing", () => {
    const x = { ...region("x", 4000, 5000), layer: 1 };
    x.effect = { ...x.effect, blend: "darken" };
    expect(packLayers({ ...regions, x })).toEqual([]);
  });
  it("never moves a Darken region down to the base lane", () => {
    const x = { a: { ...region("a", 0, 8000), layer: 1 } };
    const dark = { ...region("x", 5000, 7000), layer: 1 };
    expect(freeLayer(x, dark)).toBe(0);
    dark.effect = { ...dark.effect, blend: "darken" };
    expect(freeLayer(x, dark)).toBe(2);
  });
  it("is null when every layer is taken", () => {
    const full = {
      ...regions,
      y: { ...region("y", 0, 2000), layer: 1 },
      z: { ...region("z", 0, 2000), layer: 2 }
    };
    expect(freeLayer(full, region("x", 500, 1500))).toBeNull();
  });
});

describe("link actions", () => {
  const regions = byId(
    region("a", 0, 1000),
    { ...region("b", 2000, 3000), parentId: "a" },
    region("c", 4000, 5000),
    { ...region("d", 6000, 7000), parentId: "c" }
  );
  it("unlinks every copy of an original", () => {
    expect(unlinkAllCopies(regions, "a")).toEqual([{ ...regions.b, parentId: undefined }]);
  });
  it("links regions to an original, with their own copies", () => {
    const linked = linkTo(regions, "a", ["c"]);
    expect(linked.map((r) => [r.id, r.parentId])).toEqual([
      ["c", "a"],
      ["d", "a"]
    ]);
  });
  it("links to the original when the clicked region is a copy", () => {
    expect(linkTo(regions, "b", ["c"])[0].parentId).toBe("a");
  });
});
