import { deckHeld, DeckReaderService } from "@backend/nest/features/led/deck-reader.service";
import { performance } from "perf_hooks";
import type { DeckStateInfo, TrackState } from "rekordbox-reader";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

  it("passes the stem levels on, where StemMixer publishes them", () => {
    update(reading(deck(1), deck(1, 1, { valid: ALL_VALID & ~(1 << 11) })));
    expect(reader.getDecks().map((d) => d?.stems)).toEqual([[0.5, 0.5, 0.5, 0.5], undefined]);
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

  describe("in a loop, where rekordbox says the deck doesn't play", () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());
    const STEP = 0.04;
    /** Steps of a 0.4 s loop from 10 s, from `from` on. */
    const goRound = (steps: number, from = 10): void => {
      for (let i = 0; i < steps; i++) {
        now += STEP * 1000;
        update(reading(deck(10 + ((from - 10 + (i + 1) * STEP) % 0.4), 0)));
      }
    };

    it("keeps playing, and is back at the loop's start in time", () => {
      update(reading(deck(10)));
      goRound(25);
      expect(reader.snapshot().decks[0]!.rate).toBeGreaterThan(0); // the cursor moves on
      const d = reader.getDecks()[0]!;
      expect(d.playing).toBe(true);
      expect(d.loop!.endMs).toBeCloseTo(10_400);
      expect(d.loop!.startMs).toBeCloseTo(10_000);
      // a strip is sent its state ahead: never what comes after the loop
      expect(reader.deckTimeMs(0, now, 230)).toBeCloseTo(10_030);
      now += 40;
      update(reading(deck(10.24)));
      expect(reader.getDecks()[0]!.loop).toBeUndefined(); // left the loop
      expect(reader.deckTimeMs(0, now, 230)).toBeCloseTo(10_470);
    });

    it("knows a loop where rekordbox does say it plays by its second round, a cue jump never", () => {
      const goOn = (steps: number) => {
        for (let i = 0; i < steps; i++) {
          now += 40;
          update(reading(deck((reader.getDecks()[0]!.timeMs + 40) / 1000)));
        }
      };
      const back = (to: number) => {
        now += 40;
        update(reading(deck(to)));
      };
      update(reading(deck(10)));
      goOn(9);
      back(10);
      expect(reader.deckTimeMs(0, now, 500)).toBeCloseTo(10_500); // a hot cue?
      goOn(9);
      back(10);
      expect(reader.deckTimeMs(0, now, 500)).toBeCloseTo(10_100); // no, round again
      goOn(12); // left it
      expect(reader.deckTimeMs(0, now, 500)).toBeCloseTo(10_980);
      back(10.2); // a cue jump of another length
      expect(reader.deckTimeMs(0, now, 500)).toBeCloseTo(10_700);
    });

    it("stops once its position stands still, though the reader is silent then", () => {
      const listener = vi.fn();
      update(reading(deck(10)));
      now += 20;
      update(reading(deck(10.02, 0)));
      expect(reader.getDecks()[0]!.playing).toBe(true);
      expect(reader.snapshot().decks[0]).toMatchObject({ rate: 0, readMs: 10_020 }); // the cursor waits
      reader.onChange(listener);
      now += 200;
      expect(reader.deckTimeMs(0, now)).toBe(10_020); // held meanwhile, not run on
      now += 301;
      vi.advanceTimersByTime(501);
      expect(reader.getDecks()[0]!.playing).toBe(false);
      expect(reader.deckTimeMs(0, now)).toBe(10_020);
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it("holds a roll shorter than the position's steps at its start", () => {
      update(reading(deck(10)));
      // 1/8 beat at 120 BPM as rekordbox reported it: 62.5 ms, in steps of 42.7 ms
      let at = 10_000;
      for (const step of [42.7, -19.8, 42.7, -19.8, -19.8, 42.7, -19.8, -19.8, 42.7]) {
        now += 42.7;
        at += step;
        update(reading(deck(at / 1000, 0)));
      }
      const d = reader.getDecks()[0]!;
      expect(d.playing && deckHeld(d, now)).toBe(true);
      expect(reader.deckTimeMs(0, now, 200)).toBe(d.loop!.startMs);
      expect(Math.abs(d.loop!.startMs - 10_000)).toBeLessThan(43);
      for (let i = 0; i < 3; i++) {
        now += 42.7;
        at += 42.7;
        update(reading(deck(at / 1000)));
      }
      expect(deckHeld(reader.getDecks()[0]!, now)).toBe(false); // left it
    });

    it("keeps a scratched deck playing", () => {
      update(reading(deck(10)));
      let at = 10_000;
      for (const step of [6, 0, -5, -16, -23, -23, -11, -1, 9, 20, 24, 24, 0, -20]) {
        now += 43;
        at += step;
        update(reading(deck(at / 1000, 0)));
        expect(reader.getDecks()[0]!.playing).toBe(true);
      }
    });

    it("plays again when started inside the loop, not when a paused deck is sought", () => {
      update(reading(deck(10, 0)));
      for (const to of [30, 60, 12, 11]) {
        now += 40;
        update(reading(deck(to, 0)));
        expect(reader.getDecks()[0]!.playing).toBe(false);
      }
      now += 40;
      update(reading(deck(10, 0)));
      goRound(5);
      expect(reader.getDecks()[0]!.playing).toBe(true);
    });

    it("takes a song loaded onto the deck for a stopped one", () => {
      update(reading(deck(10)));
      now += 40;
      update(reading(deck(0, 0, { songId: 43 })));
      expect(reader.getDecks()[0]!.playing).toBe(false);
    });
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
