import { create } from "zustand";

/**
 * DJ mode in the renderer: whether it is on, and the latest rekordbox deck state
 * pushed by the backend (positions as of `receivedAt`).
 */
interface DjState {
  enabled: boolean;
  decks: DjDecksPush | null;
  /** performance.now() when `decks` arrived. */
  receivedAt: number;
  setEnabled: (enabled: boolean) => void;
  setDecks: (decks: DjDecksPush) => void;
}

export const useDjStore = create<DjState>((set) => ({
  enabled: false,
  decks: null,
  receivedAt: 0,
  setEnabled: (enabled) => set({ enabled }),
  setDecks: (push) => {
    const now = performance.now();
    set({
      decks: { ...push, decks: push.decks.map((d, i) => steady(d, i, now)) },
      receivedAt: now
    });
  }
}));

/** Shown this far (ms) ahead of its deck at most, a position waits; further off, it jumps there. */
const MAX_AHEAD_MS = 300;
/** How far ahead (ms) a running position is slowed to half its speed. */
const SLOWEST_AHEAD_MS = 100;

/**
 * A deck shown running on past where it stopped: the position stays there instead of jumping
 * back, and lets the deck catch up once it plays. Not when the deck itself went back.
 */
function steady(d: DjDecksPush["decks"][number], index: number, now: number): typeof d {
  const prev = useDjStore.getState().decks?.decks[index];
  if (!d || prev?.songId !== d.songId || d.readMs < prev.readMs) return d;
  const timeMs = deckTimeMs(index, now) ?? d.timeMs;
  const ahead = timeMs - d.timeMs;
  if (ahead <= 0 || ahead > MAX_AHEAD_MS) return d;
  return { ...d, timeMs, rate: d.rate * (1 - Math.min(1, ahead / SLOWEST_AHEAD_MS) / 2) };
}

/** As the backend's MAX_RUN_ON_MS (deck-reader.service.ts). */
const HELD_MS = 250;

/**
 * A deck's current position (ms): the pushed position moved on by the time since
 * it arrived, at the deck's playback speed. Null without a reading.
 */
export function deckTimeMs(index: number, now = performance.now()): number | null {
  const { decks, receivedAt } = useDjStore.getState();
  const d = decks?.decks[index];
  if (!d) return null;
  // a playing deck is pushed all the time: silence means it is held by its platter
  return d.playing ? d.timeMs + Math.min(now - receivedAt, HELD_MS) * d.rate : d.timeMs;
}

/** A channel fader below this counts as down (its deck isn't heard). */
const FADER_DOWN = 0.05;

/** DJ mode: the decks playing with their fader up, each at its current position. */
export function heardDecks(now = performance.now()): { songId: string; timeMs: number }[] {
  const { enabled, decks } = useDjStore.getState();
  if (!enabled) return [];
  return (decks?.decks ?? []).flatMap((d, i) =>
    d?.songId && d.playing && !(d.fader < FADER_DOWN)
      ? [{ songId: d.songId, timeMs: deckTimeMs(i, now) ?? d.timeMs }]
      : []
  );
}
