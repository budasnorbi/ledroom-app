import { describe, expect, it } from "vitest";
import {
  bpmScore,
  keyScore,
  matchLibrary,
  searchCatalog,
  textRank
} from "@backend/nest/features/song-request/catalog";
import type { LibraryTrack } from "@backend/nest/features/set-builder/set-builder.schemas";

const track = (
  id: string,
  artist: string,
  title: string,
  camelot: string | null,
  bpm: number | null = 124,
  genre: string | null = "House"
): LibraryTrack => ({
  id,
  title,
  artist,
  genre,
  bpm,
  key: null,
  camelot,
  energy: null,
  phases: [],
  lengthS: 200,
  mix: null,
  rating: null,
  filePath: `D:/Music/${id}.mp3`,
  url: "",
  imageUrl: null
});

const NOW = track("now", "DJ", "Playing", "8A", 124, "House");
const LIBRARY = [
  track("1", "Zed", "Clash", "3B"),
  track("2", "Beyoncé", "Halo", "9A"),
  track("3", "Avicii", "Levels", "8A"),
  track("4", "Avicii", "Wake Me Up", "8B", 124, "Pop"),
  track("5", "Pendulum", "Same Key DnB", "8A", 174, "Drum & Bass"),
  track("6", "Nobody", "No Key", null),
  track("7", "Halftime", "Hip Hop", "8A", 62, "House")
];

const search = (
  q: string,
  now: LibraryTrack | null,
  extra: Partial<Parameters<typeof searchCatalog>[1]> = {}
) => searchCatalog(LIBRARY, { q, now, offset: 0, limit: 50, ...extra });

describe("song request catalog", () => {
  it("scores tempos, with half and double time", () => {
    expect(bpmScore(124, 125)).toBe(1);
    expect(bpmScore(124, 130)).toBe(0.7);
    expect(bpmScore(124, 174)).toBe(0);
    expect(bpmScore(124, 62)).toBe(1);
    expect(bpmScore(87, 174)).toBe(1);
    expect(bpmScore(null, 120)).toBe(0.3);
  });

  it("scores keys like the set builder", () => {
    expect(keyScore("8A", "8A")).toBe(1);
    expect(keyScore("8A", "9A")).toBeGreaterThan(keyScore("8A", "10A"));
    expect(keyScore("8A", "3B")).toBe(0);
    expect(keyScore("Am", "8A")).toBe(1);
    expect(keyScore("8A", null)).toBe(0.3);
  });

  it("ranks a search by what follows the track playing: key, tempo, genre", () => {
    // "e" is in every track: the text matches tie, so the fit decides
    const ids = search("e", NOW).tracks.map((t) => t.id);
    // same key + tempo + genre, then neighbours; same-key drum & bass falls behind a house clash
    expect(ids.slice(0, 2)).toEqual(["3", "7"]);
    expect(ids.indexOf("2")).toBeLessThan(ids.indexOf("4")); // same genre wins between two fits
    expect(ids.indexOf("1")).toBeLessThan(ids.indexOf("5"));
    expect(search("e", NOW).ranked).toBe(true);
  });

  it("lists the whole library A-Z by title when browsing, whatever plays, with index letters", () => {
    const lib = [
      ...LIBRARY,
      track("8", "Ádám", "Ébredés", null),
      track("9", "Example", "01 Changed The Way You Kiss Me", null),
      track("10", "X", "(PYRO DACH) Friends", null)
    ];
    for (const now of [NOW, null]) {
      const page = searchCatalog(lib, { q: "", now, offset: 0, limit: 50 });
      expect(page.ranked).toBe(false);
      expect(page.tracks.map((t) => `${t.letter} ${t.title}`)).toEqual([
        "C Clash",
        "E Ébredés",
        "H Halo",
        "H Hip Hop",
        "L Levels",
        "N No Key",
        "S Same Key DnB",
        "W Wake Me Up",
        // digits and symbols last, like iOS Contacts
        "# (PYRO DACH) Friends",
        "# 01 Changed The Way You Kiss Me"
      ]);
    }
    // a search has no index letters
    expect(search("halo", null).tracks[0]).not.toHaveProperty("letter");
  });

  it("sorts the library once, not for every page a guest scrolls to", () => {
    let read = 0;
    const lib = Array.from({ length: 50 }, (_, i) => {
      const t = track(String(i), "A", "", "8A");
      return Object.defineProperty(t, "title", { get: () => (read++, `Song ${i}`) });
    });
    const page = (offset: number, exclude = new Set<string>()) =>
      searchCatalog(lib, { q: "", now: null, offset, limit: 10, exclude }).tracks.map((t) => t.id);
    expect(page(0)[1]).toBe("1");
    read = 0;
    expect(page(10)[0]).toBe("10");
    expect(read).toBe(10);
    // what played since is still left out
    expect(page(0, new Set(["1"]))[1]).toBe("2");
    // the library read again is another list
    expect(
      searchCatalog(lib.slice(5), { q: "", now: null, offset: 0, limit: 1 }).tracks[0].id
    ).toBe("5");
  });

  it("finds every word in artist and title, without accents", () => {
    expect(search("beyonce", NOW).tracks.map((t) => t.id)).toEqual(["2"]);
    expect(search("avicii wake", NOW).tracks.map((t) => t.id)).toEqual(["4"]);
    expect(search("nothing like this", null).total).toBe(0);
  });

  it("lists exact and starting matches first when searching", () => {
    const lib = [
      track("a", "Zed", "I Love This Night", "8A"), // fits the mix best, but only contains "love"
      track("b", "Someone", "Lovely", "3B"),
      track("c", "Other", "Love", "3B")
    ];
    const ids = searchCatalog(lib, { q: "love", now: NOW, offset: 0, limit: 10 }).tracks.map(
      (t) => t.id
    );
    expect(ids).toEqual(["c", "b", "a"]);
    expect(textRank(lib[2], ["love"])).toBe(3);
    expect(textRank(lib[2], [])).toBe(0);
  });

  it("recognizes a pasted song the DJ owns, only when sure", () => {
    const lib = [
      track("lv", "Avicii", "Levels (Radio Edit)", "8A"),
      track("ext", "Avicii", "Wake Me Up (Extended Mix)", "8A")
    ];
    lib[0].lengthS = 200;
    lib[1].lengthS = 360;
    const m = (song: Partial<Parameters<typeof matchLibrary>[1]>) =>
      matchLibrary(lib, { source: "spotify", title: "", artists: [], durationSec: null, ...song });
    expect(m({ title: "Levels", artists: ["Avicii"], durationSec: 199 })).toBe("lv");
    expect(
      m({ source: "youtube", title: "Avicii - Levels (Official Video)", artists: ["AviciiVEVO"] })
    ).toBe("lv");
    expect(m({ title: "Levels", artists: ["Karaoke Band"], durationSec: 199 })).toBeNull();
    // radio edit link vs the DJ's extended mix: download instead
    expect(m({ title: "Wake Me Up", artists: ["Avicii"], durationSec: 247 })).toBeNull();
  });

  it("pages, leaves excluded tracks out, and shows guests the song only", () => {
    const page = search("", null, { offset: 1, limit: 2, exclude: new Set(["3", "4"]) });
    expect(page.total).toBe(5);
    expect(page.tracks).toEqual([
      { id: "2", title: "Halo", artist: "Beyoncé", art: false, letter: "H" },
      { id: "7", title: "Hip Hop", artist: "Halftime", art: false, letter: "H" }
    ]);
  });
});
