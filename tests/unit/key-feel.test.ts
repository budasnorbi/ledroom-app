import { describe, expect, it } from "vitest";
import { keyName } from "../../src/backend/nest/features/set-builder/camelot";
import { keyFeel } from "../../src/frontend/utils/key-feel";

describe("keyName", () => {
  it("names Camelot keys as DJ software does", () => {
    expect(keyName("8A")).toBe("A minor");
    expect(keyName("8B")).toBe("C major");
    expect(keyName("1A")).toBe("A♭ minor");
    expect(keyName("12B")).toBe("E major");
    expect(keyName("Am")).toBe("A minor");
    expect(keyName(null)).toBeNull();
  });
});

describe("keyFeel", () => {
  it("says how a key feels after the one played before", () => {
    expect(keyFeel("8A", "8A")).toMatch(/^Same key/);
    expect(keyFeel("9A", "8A")).toMatch(/^\+1: smooth lift/);
    expect(keyFeel("7A", "8A")).toMatch(/^−1/);
    expect(keyFeel("10A", "8A")).toMatch(/^\+2 energy boost/);
    expect(keyFeel("3A", "8A")).toMatch(/^\+7, a semitone up/);
    expect(keyFeel("1A", "8A")).toMatch(/^−7/);
    expect(keyFeel("6A", "8A")).toMatch(/^−2/);
    expect(keyFeel("5B", "8A")).toMatch(/^Clashes/);
    expect(keyFeel("9A", "8A")).toMatch(/\(from 8A\)$/);
  });

  it("tells the relative and diagonal moves by their direction", () => {
    expect(keyFeel("8B", "8A")).toMatch(/^Relative major: .*brighter/);
    expect(keyFeel("8A", "8B")).toMatch(/^Relative minor: .*darker/);
    expect(keyFeel("9B", "8A")).toMatch(/^Diagonal: a fresh, brighter/);
    expect(keyFeel("7A", "8B")).toMatch(/^Diagonal: a softer, moodier/);
  });

  it("without a key to go from: the key's own colour; null for an unknown key", () => {
    expect(keyFeel("8A", null)).toMatch(/^Minor: darker/);
    expect(keyFeel("8B", null)).toMatch(/^Major: brighter/);
    expect(keyFeel(null, "8A")).toBeNull();
  });
});
