import type WaveSurfer from "wavesurfer.js";

/** Below this on-screen beat spacing (px), snapping coarsens from beats to bars. */
const MIN_BEAT_PX = 12;

/** Index of the entry in the ascending `times` closest to `t` (binary search). */
export const nearestIndex = (times: number[], t: number) => {
  let lo = 0;
  let hi = times.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 && t - times[lo - 1] <= times[lo] - t ? lo - 1 : lo;
};

/**
 * Snap targets in seconds, ascending. The analysed beats are the source of truth
 * (they follow tempo changes); a constant grid from the first BPM is only the
 * fallback for songs without per-beat data (`buildFallbackGrid` once the duration
 * is known).
 */
export function beatSnap(
  ws: WaveSurfer,
  beats: { offsetMs: number; beatWithinBar: number }[],
  encoderDelayMs: number,
  beatInterval: number,
  timeOffset: number
) {
  const beatTimes = beats.map((b) => (b.offsetMs - encoderDelayMs) / 1000);
  const barTimes = beats
    .filter((b) => b.beatWithinBar === 1)
    .map((b) => (b.offsetMs - encoderDelayMs) / 1000);

  const buildFallbackGrid = (duration: number) => {
    if (beatTimes.length || !(beatInterval > 0)) return;
    for (let i = 0, t = timeOffset; t <= duration; i++, t = timeOffset + i * beatInterval) {
      if (t < 0) continue;
      beatTimes.push(t);
      if (i % 4 === 0) barTimes.push(t);
    }
  };

  const gridTimes = (bars: boolean) => (bars && barTimes.length ? barTimes : beatTimes);

  const snapTime = (t: number, bars: boolean) => {
    const times = gridTimes(bars);
    return times.length ? times[nearestIndex(times, t)] : t;
  };

  /** Snap to bars instead of beats when beats are too dense on screen to aim at. */
  const isZoomedOut = () => {
    const duration = ws.getDuration();
    if (!duration || !(beatInterval > 0)) return false;
    return (ws.getWrapper().scrollWidth / duration) * beatInterval < MIN_BEAT_PX;
  };

  return { beatTimes, buildFallbackGrid, gridTimes, snapTime, isZoomedOut };
}
