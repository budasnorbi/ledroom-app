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
  setDecks: (decks) => set({ decks, receivedAt: performance.now() })
}));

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
  const held = now - receivedAt > HELD_MS;
  return d.playing && !held ? d.timeMs + (now - receivedAt) * d.rate : d.timeMs;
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
