import { describe, expect, it } from "vitest";
import { parseEnergy, trackEnergy } from "@backend/nest/features/set-builder/energy";

describe("parseEnergy", () => {
  it("reads a bare Mixed In Key number", () => {
    expect(parseEnergy("7")).toBe(7);
    expect(parseEnergy(" 3 ")).toBe(3);
    expect(parseEnergy("10")).toBe(10);
  });

  it("reads the labelled form, also inside a longer comment", () => {
    expect(parseEnergy("Energy 7")).toBe(7);
    expect(parseEnergy("8A - Energy 6")).toBe(6);
    expect(parseEnergy("energy = 9")).toBe(9);
  });

  it("rejects anything else", () => {
    expect(parseEnergy(null)).toBeNull();
    expect(parseEnergy("")).toBeNull();
    expect(parseEnergy("0")).toBeNull();
    expect(parseEnergy("13")).toBeNull();
    expect(parseEnergy("130 Cm")).toBeNull();
    expect(parseEnergy("https://example.com/energy-5")).toBeNull();
  });
});

describe("trackEnergy", () => {
  it("prefers the comment, falls back to a labelled label tag", () => {
    expect(trackEnergy("7", "Energy 3")).toBe(7);
    expect(trackEnergy(null, "Energy 6")).toBe(6);
    expect(trackEnergy("notes", "5")).toBeNull();
    expect(trackEnergy(null, null)).toBeNull();
  });
});
