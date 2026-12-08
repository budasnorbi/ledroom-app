import { keyRelation, parseKey, toCamelot } from "@backend/nest/features/set-builder/camelot";
import { parseEnergy, trackEnergy } from "@backend/nest/features/set-builder/energy";
import { describe, expect, it } from "vitest";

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
