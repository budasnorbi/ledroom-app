import { describe, expect, it } from "vitest";
import {
  compatibleKeys,
  energyMoveKeys,
  formatCamelot,
  keyName,
  keyRelation,
  parseKey,
  shiftKey,
  toCamelot
} from "@backend/nest/features/set-builder/camelot";

describe("parseKey", () => {
  it("reads Camelot codes", () => {
    expect(parseKey("8A")).toEqual({ num: 8, letter: "A" });
    expect(parseKey("08A")).toEqual({ num: 8, letter: "A" });
    expect(parseKey("12b")).toEqual({ num: 12, letter: "B" });
    expect(parseKey("0")).toBeNull();
    expect(parseKey("13A")).toBeNull();
    expect(parseKey(null)).toBeNull();
  });

  it("reads Open Key codes (1m = 8A)", () => {
    expect(parseKey("1m")).toEqual({ num: 8, letter: "A" });
    expect(parseKey("1d")).toEqual({ num: 8, letter: "B" });
    expect(parseKey("6d")).toEqual({ num: 1, letter: "B" });
    expect(parseKey("12m")).toEqual({ num: 7, letter: "A" });
  });

  it("reads classic codes with accidentals and long forms", () => {
    expect(parseKey("Am")).toEqual({ num: 8, letter: "A" });
    expect(parseKey("A minor")).toEqual({ num: 8, letter: "A" });
    expect(parseKey("C")).toEqual({ num: 8, letter: "B" });
    expect(parseKey("Cmaj")).toEqual({ num: 8, letter: "B" });
    expect(parseKey("F#m")).toEqual({ num: 11, letter: "A" });
    expect(parseKey("Db")).toEqual({ num: 3, letter: "B" });
    expect(parseKey("B♭m")).toEqual({ num: 3, letter: "A" });
    expect(parseKey("H")).toBeNull();
  });
});

describe("keyName / toCamelot", () => {
  it("names keys both ways", () => {
    expect(keyName("8A")).toBe("A minor");
    expect(keyName("8B")).toBe("C major");
    expect(keyName("12B")).toBe("E major");
    expect(keyName("nope")).toBeNull();
    expect(toCamelot("Am")).toBe("8A");
    expect(toCamelot("C#m")).toBe("12A");
  });
});

describe("keyRelation", () => {
  const rel = (from: string, to: string) => keyRelation(parseKey(from)!, parseKey(to)!);

  it("recognises wheel moves", () => {
    expect(rel("8A", "8A").move).toBe("same");
    expect(rel("8A", "9A").move).toBe("up1");
    expect(rel("8A", "7A").move).toBe("down1");
    expect(rel("8A", "10A").move).toBe("up2");
    expect(rel("8A", "6A").move).toBe("down2");
    expect(rel("8A", "3A").move).toBe("semitone-up");
    expect(rel("8A", "1A").move).toBe("semitone-down");
    expect(rel("8A", "8B").move).toBe("relative");
    expect(rel("8A", "9B").move).toBe("diagonal");
    expect(rel("9B", "8A").move).toBe("diagonal");
    expect(rel("8A", "12B").move).toBe("clash");
  });

  it("scores best moves highest and labels the pair", () => {
    expect(rel("8A", "8A").score).toBe(1);
    expect(rel("8A", "12B").score).toBe(0);
    expect(rel("8A", "9A").label).toBe("8A→9A +1");
  });
});

describe("related key lists", () => {
  it("lists compatible keys in move order", () => {
    expect(compatibleKeys("8A")).toEqual(["8A", "7A", "9A", "8B"]);
  });

  it("lists energy-move keys in move order", () => {
    expect(energyMoveKeys("8A")).toEqual(["10A", "3A", "6A", "1A", "9B"]);
  });

  it("is empty for an unreadable key", () => {
    expect(compatibleKeys("nope")).toEqual([]);
  });
});

describe("toCamelot with music API key names", () => {
  it("reads hyphenated and capitalised modes", () => {
    expect(toCamelot("C#-Minor")).toBe("12A");
    expect(toCamelot("Bb major")).toBe("6B");
    expect(toCamelot("E-Major")).toBe("12B");
    expect(toCamelot("Em")).toBe("9A");
    expect(toCamelot("C")).toBe("8B");
    expect(toCamelot("F♯m")).toBe("11A");
    expect(toCamelot("H minor")).toBeNull();
    expect(toCamelot("")).toBeNull();
  });
});

describe("shiftKey", () => {
  it("moves 7 wheel steps per semitone", () => {
    const shift = (code: string, n: number) => formatCamelot(shiftKey(parseKey(code)!, n));
    expect(shift("8A", 1)).toBe("3A"); // A minor -> Bb minor
    expect(shift("8A", -1)).toBe("1A"); // A minor -> Ab minor
    expect(shift("8A", 12)).toBe("8A");
    expect(shift("12B", 1)).toBe("7B"); // E major -> F major
  });
});
