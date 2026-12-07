import { describe, expect, it } from "vitest";
import type { Region as LedRegion } from "@backend/nest/features/led/led.types";
import { linkTo, unlinkAllCopies } from "@renderer/utils/region-link-actions";

const r = (id: string, parentId?: string) => ({ id, parentId }) as LedRegion;
const regions = { o: r("o"), c1: r("c1", "o"), c2: r("c2", "o"), x: r("x") };

describe("unlinkAllCopies", () => {
  it("unlinks every copy of the original", () => {
    const out = unlinkAllCopies(regions, "o");
    expect(out.map((c) => [c.id, c.parentId])).toEqual([
      ["c1", undefined],
      ["c2", undefined]
    ]);
  });

  it("is empty when nothing is linked", () => {
    expect(unlinkAllCopies(regions, "x")).toEqual([]);
  });
});

describe("linkTo", () => {
  it("links regions to the source's original", () => {
    const out = linkTo(regions, "o", ["x", "c1"]);
    expect(out.map((c) => [c.id, c.parentId]).sort()).toEqual([
      ["c1", "o"],
      ["x", "o"]
    ]);
  });

  it("follows a copy to its original and skips the original itself", () => {
    const out = linkTo(regions, "c1", ["o", "x"]);
    expect(out).toEqual([{ ...regions.x, parentId: "o" }]);
  });

  it("links the children of a linked region too", () => {
    const nested = { o: r("o"), c1: r("c1", "o"), g1: r("g1", "c1"), x: r("x") };
    const out = linkTo(nested, "x", ["c1"]);
    expect(out.map((c) => [c.id, c.parentId]).sort()).toEqual([
      ["c1", "x"],
      ["g1", "x"]
    ]);
  });

  it("ignores unknown ids", () => {
    expect(linkTo(regions, "o", ["nope"])).toEqual([]);
  });
});
