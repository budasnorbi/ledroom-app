import { heardDecks, useDjStore } from "@render/store/dj.store";
import { describe, expect, it } from "vitest";

const deck = (songId: string, over = {}) => ({
  songId,
  timeMs: 1000,
  readMs: 1000,
  bpm: 120,
  playing: true,
  fader: 1,
  rate: 1.1,
  ...over
});
const heard = (enabled: boolean, decks: DjDecksPush["decks"]) => {
  useDjStore.setState({ enabled, decks: { connected: true, decks }, receivedAt: 0 });
  return heardDecks(100);
};

describe("heardDecks (what M marks in DJ mode)", () => {
  it("is every playing deck with its fader up, at its position now", () => {
    expect(heard(true, [deck("a", { playing: false }), deck("b")])).toEqual([
      { songId: "b", timeMs: 1110 }
    ]);
    expect(heard(true, [deck("a", { fader: 0 }), deck("b")]).map((d) => d.songId)).toEqual(["b"]);
    expect(heard(true, [deck("a"), deck("b")])).toHaveLength(2);
  });

  it("is none outside DJ mode or without a loaded song", () => {
    expect(heard(false, [deck("a"), deck("b")])).toEqual([]);
    expect(heard(true, [null, deck("b", { songId: null })])).toEqual([]);
  });
});
