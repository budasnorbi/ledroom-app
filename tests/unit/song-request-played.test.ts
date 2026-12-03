import { describe, expect, it } from "vitest";
import { NIGHT_MS, PlayedTonight } from "@backend/nest/features/song-request/played-tonight";
import { alertText } from "@backend/nest/features/song-request/request-overlay";

const deck = (songId: string, playing = true, fader = 1) => ({ songId, playing, fader });

/** Feeds readings every 100 ms for `ms`, starting at `from`; the time after. */
function feed(
  p: PlayedTonight,
  decks: Parameters<PlayedTonight["update"]>[0],
  from: number,
  ms: number
) {
  let added = false;
  for (let t = from; t <= from + ms; t += 100) added = p.update(decks, t) || added;
  return { at: from + ms + 100, added };
}

describe("played tonight", () => {
  it("counts a track after 30 s audible, not a cued one", () => {
    const p = new PlayedTonight();
    let t = 1_000_000;
    t = feed(p, [deck("a"), deck("b", true, 0)], t, 29_000).at; // b plays in the headphones only
    expect(p.has("a", t)).toBe(false);
    const r = feed(p, [deck("a"), deck("b", true, 0)], t, 1_500);
    expect(r.added).toBe(true);
    expect(p.has("a", r.at)).toBe(true);
    expect(p.has("b", r.at)).toBe(false);
  });

  it("adds up audible time across pauses, but not reader stalls", () => {
    const p = new PlayedTonight();
    let t = 0;
    t = feed(p, [deck("a")], t, 20_000).at;
    t = feed(p, [deck("a", false)], t, 60_000).at; // paused
    p.update([deck("a")], t + 3_600_000); // one reading an hour later: counts 1 s at most
    expect(p.has("a", t)).toBe(false);
    feed(p, [deck("a")], t + 3_600_100, 10_000);
    expect(p.has("a", t + 3_610_200)).toBe(true);
  });

  it("counts one audible track per reading, even loaded on both decks", () => {
    const p = new PlayedTonight();
    let t = 1_000_000;
    // the same track juggled on both decks: 29 s of real time is not 58 s audible yet
    t = feed(p, [deck("a"), deck("a")], t, 29_000).at;
    expect(p.has("a", t)).toBe(false);
    const r = feed(p, [deck("a"), deck("a")], t, 1_500);
    expect(r.added).toBe(true);
    expect(p.has("a", r.at)).toBe(true);
  });

  it("forgets plays after a night and saves tonight's only", () => {
    const p = new PlayedTonight({ old: 0, fresh: NIGHT_MS });
    expect(p.has("old", NIGHT_MS + 1)).toBe(false);
    expect([...p.ids(NIGHT_MS + 1)]).toEqual(["fresh"]);
    expect(p.toJSON(NIGHT_MS + 1)).toEqual({ fresh: NIGHT_MS });
  });
});

describe("request alert text", () => {
  it("shows the song, or the kind of link while its title is unknown", () => {
    const a = { id: 1, source: "library" as const, title: "Levels", artists: ["Avicii"] };
    expect(alertText(a)).toBe("Avicii – Levels");
    expect(alertText({ ...a, artists: [] })).toBe("Levels");
    expect(alertText({ ...a, source: "youtube", title: "https://youtu.be/x" })).toBe(
      "YouTube link"
    );
  });
});
