import { songMatches } from "@render/utils/song-search";
import { describe, expect, it } from "vitest";

const song = { Title: "Around the World", Artist: "Daft Punk" };

describe("songMatches (song search)", () => {
  it("finds a song by its title, whatever the case", () => {
    expect(songMatches(song, "around")).toBe(true);
    expect(songMatches(song, "WORLD")).toBe(true);
    expect(songMatches(song, "harder")).toBe(false);
  });

  it("finds a song by its artist", () => {
    expect(songMatches(song, "daft")).toBe(true);
    expect(songMatches(song, "punk")).toBe(true);
  });

  it("takes words in any order, from title and artist together", () => {
    expect(songMatches(song, "daft around")).toBe(true);
    expect(songMatches(song, "world punk the")).toBe(true);
    // every word has to be there
    expect(songMatches(song, "daft harder")).toBe(false);
  });

  it("finds a song by its whole ID, not by a part of it", () => {
    const withId = { ...song, ID: "5029830" };
    expect(songMatches(withId, "5029830")).toBe(true);
    expect(songMatches(withId, " 5029830 ")).toBe(true);
    expect(songMatches(withId, "5029")).toBe(false);
    expect(songMatches(withId, "5029831")).toBe(false);
  });

  it("an empty search matches every song", () => {
    expect(songMatches(song, "")).toBe(true);
    expect(songMatches(song, "   ")).toBe(true);
  });

  it("copes with songs without a title or an artist", () => {
    expect(songMatches({ Title: null, Artist: null }, "x")).toBe(false);
    expect(songMatches({ Title: null, Artist: null }, "")).toBe(true);
    expect(songMatches({ Title: "Intro", Artist: null }, "intro")).toBe(true);
    // a song remembered by an older version has no artist field at all
    expect(songMatches({ Title: "Intro" }, "intro")).toBe(true);
    expect(songMatches({ Title: "Intro" }, "null")).toBe(false);
  });
});
