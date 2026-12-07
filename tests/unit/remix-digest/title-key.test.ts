import { describe, expect, it } from "vitest";
import { parseTitleKey } from "@backend/nest/features/remix-digest/lib/title-key";

describe("parseTitleKey", () => {
  it("reads explicit Camelot mentions", () => {
    expect(parseTitleKey("Artist - Song (Camelot 9A)")).toEqual({
      camelot: "9A",
      source: "camelot",
      shift: 0
    });
    expect(parseTitleKey("key: 12b")).toEqual({ camelot: "12B", source: "camelot", shift: 0 });
    expect(parseTitleKey("[7A] Edit")).toEqual({ camelot: "7A", source: "camelot", shift: 0 });
  });

  it("reads traditional note names", () => {
    expect(parseTitleKey("F# minor")).toEqual({ camelot: "11A", source: "note", shift: 0 });
    expect(parseTitleKey("in the key of C major")).toEqual({
      camelot: "8B",
      source: "note",
      shift: 0
    });
    expect(parseTitleKey("Ab min Bootleg")).toEqual({ camelot: "1A", source: "note", shift: 0 });
    expect(parseTitleKey("(Em) Mashup")).toEqual({ camelot: "9A", source: "note", shift: 0 });
    expect(parseTitleKey("Bbm VIP")).toEqual({ camelot: "3A", source: "note", shift: 0 });
    expect(parseTitleKey("Song [Am] Edit")).toEqual({ camelot: "8A", source: "note", shift: 0 });
  });

  it('does not read the word "Am" in Title Case titles as A minor', () => {
    expect(parseTitleKey("Who Am I (Bootleg)")).toBeNull();
    expect(parseTitleKey("I Am Not Alone (Edit)")).toBeNull();
  });

  it("falls back to a bare Camelot token", () => {
    expect(parseTitleKey("Song Title 5A")).toEqual({ camelot: "5A", source: "camelot", shift: 0 });
    expect(parseTitleKey("No key here")).toBeNull();
  });

  it("applies semitone shifts across remixes", () => {
    expect(parseTitleKey("Song (Camelot 8A) (+1)")).toEqual({
      camelot: "3A",
      source: "camelot",
      shift: 1
    });
    expect(parseTitleKey("8A remix, pitch up")).toEqual({
      camelot: "3A",
      source: "camelot",
      shift: 1
    });
    expect(parseTitleKey("key of A minor (key down 2)")).toEqual({
      camelot: "6A",
      source: "note",
      shift: -2
    });
    expect(parseTitleKey("F#m transposed: -3")).toEqual({
      camelot: "2A",
      source: "note",
      shift: -3
    });
  });

  it("prefers the most explicit form", () => {
    // "Camelot 9A" wins over a later bare token or note mention.
    expect(parseTitleKey("Camelot 9A (A minor) 5B")?.camelot).toBe("9A");
  });
});
