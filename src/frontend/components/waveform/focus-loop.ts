import { trpcClient } from "@render/utils/trpc";
import { toast } from "sonner";
import type WaveSurfer from "wavesurfer.js";
import type { Region } from "wavesurfer.js/dist/plugins/regions.js";
import { useDjStore } from "../../store/dj.store";
import { useWavesurferStore } from "../../store/wavesurfer.store";
import { loopSpan } from "../../utils/show-review";
import { FOCUS_MAX_PX_PER_SEC } from "../../utils/timeline-view";

/** Space left and right of a focused region (L), as a share of its length. */
const FOCUS_MARGIN = 0.03;

/** How often the loop's end is checked without the page's frames (ms). */
const HIDDEN_CHECK_MS = 50;

const logError = (err: unknown) => console.error(err);

/**
 * Focus loop (L): the region fills the view and playback repeats it. The looped
 * region's times are read live, so edits apply; seeking outside it, Escape, its
 * deletion or the loop band's badge (clears the store) end the loop. The show review
 * loops a region by putting its id in the store.
 */
export function focusLoop(ws: WaveSurfer) {
  /** The region playback loops over (null: no loop). */
  let loopId: string | null = null;

  /** Zoom so `region` fills the visible width (with a small margin), centred. */
  const focusRegion = (region: { start: number; end: number }) => {
    const length = region.end - region.start;
    const width = ws.getWidth();
    const duration = ws.getDuration();
    if (!(length > 0) || !width || !duration) return;
    const px = Math.max(
      width / duration,
      Math.min(FOCUS_MAX_PX_PER_SEC, width / (length * (1 + 2 * FOCUS_MARGIN)))
    );
    ws.zoom(px);
    ws.setScroll(((region.start + region.end) / 2) * px - width / 2);
  };

  /** The range last told to the backend ("" = none), which sends the loop's start ahead. */
  let sentLoop = "";
  const sendLoop = (range: { startMs: number; endMs: number } | null) => {
    const key = range ? `${range.startMs}:${range.endMs}` : "";
    if (key === sentLoop) return;
    sentLoop = key;
    trpcClient.ledSetLoop.mutate({ range }).catch(logError);
  };

  const stopLoop = (notify = true) => {
    if (!loopId) return;
    loopId = null;
    useWavesurferStore.getState().setLoopRegionId(null);
    sendLoop(null);
    if (notify) toast("Loop off");
  };

  const startLoop = (id: string) => {
    loopId = id;
    useWavesurferStore.getState().setLoopRegionId(id);
    const range = loopRange();
    if (!range) return;
    focusRegion(range);
    const t = ws.getCurrentTime();
    if (t < range.start || t >= range.end) ws.setTime(range.start);
    // DJ mode: rekordbox plays, this player only follows it
    if (!ws.isPlaying() && !useDjStore.getState().enabled) ws.play().catch(logError);
  };

  /** L: focus and loop the selected region; again (or on the looped one) stops the loop. */
  const toggleLoop = (region: Region | null) => {
    if (loopId && (!region || region.id === loopId)) return stopLoop();
    if (!region) return;
    startLoop(region.id);
    const label = useWavesurferStore.getState().ledRegions[region.id]?.label ?? "region";
    toast(`Looping "${label}" (L to stop)`);
  };

  // from outside the player: stopped (the loop band's badge clears the store), or another region (review)
  const unsubscribe = useWavesurferStore.subscribe((state) => {
    if (state.loopRegionId === loopId) return;
    if (state.loopRegionId === null) stopLoop(!state.reviewing);
    else startLoop(state.loopRegionId);
  });

  /** The looped region's times in seconds, or null when it is gone (the loop ends). */
  const loopRange = () => {
    if (!loopId) return null;
    const { ledRegions, reviewing, barTimesMs } = useWavesurferStore.getState();
    const data = ledRegions[loopId];
    if (!data) {
      stopLoop(false);
      return null;
    }
    // the region may have been moved or resized since
    const span = loopSpan(data, reviewing ? barTimesMs : []);
    sendLoop(span);
    return { start: span.startMs / 1000, end: span.endMs / 1000 };
  };

  const repeat = (timeS: number) => {
    if (!ws.isPlaying() || useDjStore.getState().enabled) return;
    const range = loopRange();
    if (range && timeS >= range.end) ws.setTime(range.start);
  };
  ws.on("timeupdate", repeat);
  // timeupdate comes with the page's frames: one a second while the window is minimised
  const timer = setInterval(() => repeat(ws.getCurrentTime()), HIDDEN_CHECK_MS);
  // a region ending at the song's end: playback finishes before it reaches the end time
  ws.on("finish", () => {
    const range = loopRange();
    if (!range || useDjStore.getState().enabled) return;
    ws.setTime(range.start);
    ws.play().catch(logError);
  });
  // seeking outside the looped region (click elsewhere) ends the loop
  ws.on("seeking", (timeS) => {
    const range = loopRange();
    if (range && (timeS < range.start - 0.001 || timeS > range.end + 0.001)) stopLoop();
  });

  return {
    toggleLoop,
    stopLoop,
    dispose: () => {
      clearInterval(timer);
      unsubscribe();
      stopLoop(false);
    }
  };
}
