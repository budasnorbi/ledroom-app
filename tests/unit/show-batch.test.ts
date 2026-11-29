import { autoPrepQueue, batchQueue, reviewState } from "@render/utils/show-batch";
import { describe, expect, it } from "vitest";

describe("reviewState", () => {
  it("is 'no show' without regions and 'to review' with them, unless reviewed", () => {
    expect(reviewState(0, undefined)).toBe("none");
    expect(reviewState(12, undefined)).toBe("todo");
    expect(reviewState(12, { songId: "1", review: null })).toBe("todo");
    expect(reviewState(12, { songId: "1", review: "approved" })).toBe("approved");
    expect(reviewState(12, { songId: "1", review: "redo" })).toBe("redo");
  });
});

describe("batchQueue", () => {
  const ids = ["a", "b", "c", "d", "e", "f"];
  const counts = { b: 10, c: 10, d: 10, e: 10 };
  const settings = {
    c: { songId: "c", review: "approved" as const },
    d: { songId: "d", review: "redo" as const },
    e: { songId: "e", review: "edited" as const }
  };

  it("takes songs without a show and those marked for redo, in library order", () => {
    expect(batchQueue(ids, counts, settings, null)).toEqual(["a", "d", "f"]);
  });

  it("never touches approved or edited shows, shows waiting for review, or the open song", () => {
    const queue = batchQueue(ids, counts, settings, "f");
    for (const id of ["b", "c", "e", "f"]) expect(queue).not.toContain(id);
  });
});

describe("autoPrepQueue", () => {
  it("takes the deck songs without a show that weren't tried yet, once each", () => {
    expect(autoPrepQueue(["1", "2", null, "3", "3"], { "2": 8 }, new Set(["1"]))).toEqual(["3"]);
    expect(autoPrepQueue([null, ""], {}, new Set())).toEqual([]);
  });
});
