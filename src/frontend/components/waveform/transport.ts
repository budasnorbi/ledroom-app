import { trpcClient } from "@render/utils/trpc";
import type WaveSurfer from "wavesurfer.js";
import { useDjStore } from "../../store/dj.store";
import { useWavesurferStore } from "../../store/wavesurfer.store";

/** A region's start in seconds and back in ms can lie a hair before it. */
export const TIME_ROUNDING_MS = 0.001;
/** How often the renderer re-anchors the backend transport clock while playing. */
const SYNC_INTERVAL_MS = 250;

const logError = (err: unknown) => console.error(err);

/** Backend transport: the audio heard here is the master clock; paused, the strips hold a still frame. */
export function playerTransport(ws: WaveSurfer, heardTimeMs: () => number) {
  let lastSyncMs = 0;
  ws.on("play", () => {
    // DJ mode: the sound comes from rekordbox, this player only shows deck 1
    if (useDjStore.getState().enabled) return ws.pause();
    trpcClient.ledPlay.mutate({ fromMs: heardTimeMs() }).catch(logError);
  });
  /**
   * While paused with live preview on, show the still frame of `timeMs`: every
   * region on air then, every layer (strips + Stage view alike); outside every
   * region, stop the preview. With `pausing`, playback stops too: the strips stay
   * where they are.
   */
  const previewAt = (atMs: number, pausing = false) => {
    const timeMs = atMs + TIME_ROUNDING_MS;
    const { livePreview, ledRegions, setPreviewClock } = useWavesurferStore.getState();
    const pause = (hold: boolean) => trpcClient.ledPause.mutate({ hold }).catch(logError);
    if (!livePreview) return void (pausing && pause(false));
    const hit = Object.values(ledRegions).find(
      (r) => !r.hidden && timeMs >= r.startMs && timeMs < r.endMs
    );
    if (!hit) {
      if (pausing) pause(false);
      setPreviewClock(null);
      trpcClient.wledEndPreview.mutate().catch(logError);
      return;
    }
    setPreviewClock({ regionId: hit.id, atMs: timeMs });
    if (pausing) return void pause(true);
    trpcClient.ledPreviewAt.mutate({ timeMs }).catch(logError);
  };

  ws.on("pause", () => {
    // The backend switches off what playback turned on; with live preview on,
    // the strips freeze as they are.
    previewAt(ws.getCurrentTime() * 1000, true);
  });
  /** The song goes back to where it was left: the strips wait for a click or play (the DJ's wish). */
  let reopening = false;
  ws.on("seeking", (timeS) => {
    // DJ mode moves the cursor every frame to follow rekordbox: nothing to send
    if (useDjStore.getState().enabled) return;
    trpcClient.ledSeek.mutate({ timeMs: timeS * 1000 }).catch(logError);
    if (!ws.isPlaying() && !reopening) previewAt(timeS * 1000);
  });
  const syncClock = () => {
    const now = performance.now();
    if (!ws.isPlaying() || now - lastSyncMs < SYNC_INTERVAL_MS) return;
    lastSyncMs = now;
    trpcClient.ledSync.mutate({ timeMs: heardTimeMs() }).catch(logError);
  };
  ws.on("timeupdate", syncClock);
  // timeupdate comes with the page's frames: one a second while the window is minimised
  const syncTimer = setInterval(syncClock, SYNC_INTERVAL_MS);

  /** Moves the playhead without lighting the strips. */
  const seekQuietly = (timeS: number) => {
    reopening = true;
    ws.setTime(timeS);
    reopening = false;
  };

  return { previewAt, seekQuietly, dispose: () => clearInterval(syncTimer) };
}
