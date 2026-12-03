import type WaveSurfer from "wavesurfer.js";
import { deckTimeMs, useDjStore } from "../../store/dj.store";

/**
 * DJ mode: this player shows rekordbox deck 1, muted, its cursor at the deck's
 * position. Returns the cleanup.
 */
export function followDeck(ws: WaveSurfer, songId: string, encoderDelayMs: number): () => void {
  let followFrame = 0;
  const follow = () => {
    followFrame = requestAnimationFrame(follow);
    const deck = useDjStore.getState().decks?.decks[0];
    const t = deckTimeMs(0);
    // until App has switched to the deck's song, the position belongs to another song
    if (!deck || deck.songId !== songId || t === null || !ws.getDuration()) return;
    // the deck counts on rekordbox's time line; the waveform is the decoded audio's,
    // which runs the MP3 encoder delay earlier (like the beat grid drawn on it)
    const s = Math.max(0, Math.min(ws.getDuration(), (t - encoderDelayMs) / 1000));
    if (Math.abs(ws.getCurrentTime() - s) > 0.002) ws.setTime(s);
  };
  const applyDjMode = (on: boolean) => {
    cancelAnimationFrame(followFrame);
    followFrame = 0;
    ws.setMuted(on);
    if (on) {
      ws.pause();
      followFrame = requestAnimationFrame(follow);
    }
  };
  applyDjMode(useDjStore.getState().enabled);
  const unsubscribe = useDjStore.subscribe((state, prev) => {
    if (state.enabled !== prev.enabled) applyDjMode(state.enabled);
  });
  return () => {
    unsubscribe();
    cancelAnimationFrame(followFrame);
  };
}
