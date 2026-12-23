import {
  isHandled,
  MAX_TRIES,
  songsToGenerate
} from "@backend/nest/features/led/show-auto-gen.service";
import { describe, expect, it } from "vitest";

describe("songsToGenerate (background shows for new tracks)", () => {
  it("takes new analysed tracks without a show, once rekordbox had time to finish", () => {
    const firstSeen = new Map<string, number>();
    const known = new Set(["old"]);
    const withRegions = { edited: 12 };
    const analysed = ["old", "edited", "new"];
    expect(songsToGenerate(analysed, known, withRegions, firstSeen, 0, 1000)).toEqual([]);
    expect(songsToGenerate(analysed, known, withRegions, firstSeen, 999, 1000)).toEqual([]);
    expect(songsToGenerate(analysed, known, withRegions, firstSeen, 1000, 1000)).toEqual(["new"]);
  });

  it("gives up on a failing song only after a few tries, and waits between them", () => {
    expect(isHandled({ ok: true, tries: 1 })).toBe(true);
    expect(isHandled({ ok: false, tries: 1 })).toBe(false);
    expect(isHandled({ ok: false, tries: MAX_TRIES })).toBe(true);
    // the next try is set ahead: until then the other songs go first
    const firstSeen = new Map([["failed", 5000]]);
    expect(songsToGenerate(["failed", "b"], new Set(), {}, firstSeen, 1000, 0)).toEqual(["b"]);
    expect(songsToGenerate(["failed"], new Set(), {}, firstSeen, 5000, 0)).toEqual(["failed"]);
  });
});
