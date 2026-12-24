import { DeckReaderService } from "@backend/nest/features/led/deck-reader.service";
import { performance } from "perf_hooks";
import type { DeckStateInfo, TrackState } from "rekordbox-reader";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Every DeckStateValid bit set (position .. stems). */
const ALL_VALID = 0xfff;
const CFX_VALID = 1 << 10;

/** A trackState reading of decks 1 and 2 (decks 3/4 empty). */
const reading = (...decks: DeckStateInfo[]): TrackState => {
  const empty = deck(0, 0, { valid: 0 });
  return {
    deckCount: 2,
    crossfader: 0.5,
    validGlobal: 1,
    decks: [decks[0] ?? empty, decks[1] ?? empty, empty, empty]
  };
};
/** A deck at `time` s; a NaN time = no position (deck not published). */
const deck = (
  time: number,
  playing = 1,
  over: Partial<Record<"fader" | "bpm" | "songId" | "cfx" | "valid", number>> = {}
): DeckStateInfo => ({
  positionSec: Number.isNaN(time) ? 0 : time,
  bpm: over.bpm ?? 128,
  pitchPercent: 0,
  contentId: over.songId ?? 42,
  playing: playing === 1,
  fader: over.fader ?? 0.8,
  trim: 0.5,
  eqHi: 0.5,
  eqMid: 0.5,
  eqLow: 0.5,
  cfx: over.cfx ?? 0.5,
  stems: [0.5, 0.5, 0.5, 0.5],
  valid: Number.isNaN(time) ? 0 : (over.valid ?? ALL_VALID)
});

describe("DeckReaderService", () => {
  let now = 0;
  let reader: DeckReaderService;
  const update = (v: TrackState | null) =>
    (reader as unknown as { update(v: TrackState | null): void }).update(v);

  beforeEach(() => {
    now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    reader = new DeckReaderService();
  });

  it("parses a reading", () => {
    update(reading(deck(10), deck(NaN)));
    expect(reader.isConnected()).toBe(true);
    const [a, b] = reader.getDecks();
    expect(a).toMatchObject({
      fader: 0.8,
      timeMs: 10_000,
      bpm: 128,
      playing: true,
      songId: "42",
      rate: 1
    });
    expect(b).toBeNull(); // no position: deck empty
  });

  it("maps the CFX knob to -1..1 (0 = center, unknown = center)", () => {
    update(reading(deck(1, 1, { cfx: 0 }), deck(1, 1, { cfx: 1 })));
    expect(reader.getDecks().map((d) => d?.cfx)).toEqual([-1, 1]);
    update(
      reading(deck(1, 1, { cfx: 0.5 }), deck(1, 1, { cfx: 0.9, valid: ALL_VALID & ~CFX_VALID }))
    );
    expect(reader.getDecks().map((d) => d?.cfx)).toEqual([0, 0]);
  });

  it("falls back for missing values", () => {
    update(reading(deck(1, 0, { fader: NaN, bpm: 0, songId: 0 }), deck(0)));
    expect(reader.getDecks()[0]).toMatchObject({
      fader: 1,
      bpm: 120,
      songId: null,
      playing: false
    });
  });

  it("extrapolates a playing deck between readings", () => {
    update(reading(deck(10), deck(5, 0)));
    expect(reader.deckTimeMs(0, now + 30)).toBe(10_030);
    expect(reader.deckTimeMs(1, now + 30)).toBe(5000); // paused
  });

  it("keeps extrapolating from the last change while the reported time stands still", () => {
    update(reading(deck(10), deck(0)));
    now += 20;
    update(reading(deck(10), deck(0)));
    expect(reader.deckTimeMs(0, now)).toBe(10_020);
  });

  it("holds a deck whose position stands still though it plays (a hand on the platter)", () => {
    update(reading(deck(10), deck(0)));
    expect(reader.deckTimeMs(0, now + 200)).toBe(10_200);
    expect(reader.deckTimeMs(0, now + 3000)).toBe(10_000); // where the platter is
  });

  it("measures the playback rate (pitch), smoothed", () => {
    update(reading(deck(10), deck(0)));
    now += 100;
    update(reading(deck(10.102), deck(0))); // 1.02 x
    expect(reader.getDecks()[0]!.rate).toBeCloseTo(1.004);
  });

  it("ignores jumps when measuring the rate", () => {
    update(reading(deck(10), deck(0)));
    now += 100;
    update(reading(deck(60), deck(0))); // seek
    expect(reader.getDecks()[0]!.rate).toBe(1);
  });

  it("disconnects and notifies when rekordbox closes", () => {
    const listener = vi.fn();
    reader.onChange(listener);
    update(reading(deck(1), deck(2)));
    update(null);
    expect(reader.isConnected()).toBe(false);
    expect(reader.getDecks()).toEqual([null, null]);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("snapshots positions as of now", () => {
    update(reading(deck(10), deck(0)));
    now += 50;
    const snap = reader.snapshot();
    expect(snap.connected).toBe(true);
    expect(snap.decks[0]).toMatchObject({
      songId: "42",
      timeMs: 10_050,
      playing: true,
      fader: 0.8
    });
  });
});
