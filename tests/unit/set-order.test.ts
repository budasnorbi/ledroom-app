import { insertTrack } from "@render/utils/set-order";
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
