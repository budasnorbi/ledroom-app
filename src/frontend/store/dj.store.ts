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

/**
 * A deck's current position (ms): the pushed position moved on by the time since
 * it arrived, at the deck's playback speed. Null without a reading.
 */
export function deckTimeMs(index: number, now = performance.now()): number | null {
  const { decks, receivedAt } = useDjStore.getState();
  const d = decks?.decks[index];
  if (!d) return null;
  return d.playing ? d.timeMs + (now - receivedAt) * d.rate : d.timeMs;
}
