import type WaveSurfer from "wavesurfer.js";

/** Below this on-screen beat spacing (px), snapping coarsens from beats to bars. */
const MIN_BEAT_PX = 12;
/** On-screen spacing (px) half / quarter beats need before snapping uses them. */
const MIN_SUBBEAT_PX = 24;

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

  /** Nearest bar, beat or (`div` > 1) 1/`div` beat, split evenly between the beats around `t`. */
  const snapTime = (t: number, bars: boolean, div = 1) => {
    const times = gridTimes(bars);
    if (!times.length) return t;
    let i = nearestIndex(times, t);
    if (bars || div <= 1 || times.length < 2) return times[i];
    if (times[i] > t) i--;
    i = Math.max(0, Math.min(i, times.length - 2));
    const step = (times[i + 1] - times[i]) / div;
    const k = Math.round((t - times[i]) / step);
    return k === div ? times[i + 1] : times[i] + k * step;
  };

  /** On-screen beat spacing in px (0 before the song is laid out). */
  const beatPx = () => {
    const duration = ws.getDuration();
    if (!duration || !(beatInterval > 0)) return 0;
    return (ws.getWrapper().scrollWidth / duration) * beatInterval;
  };

  /** Snap to bars instead of beats when beats are too dense on screen to aim at. */
  const isZoomedOut = () => {
    const px = beatPx();
    return px > 0 && px < MIN_BEAT_PX;
  };

  /** Beat subdivisions to snap to: 4 or 2 once zoomed in far enough to aim at them, else 1. */
  const subdivisions = () => {
    const px = beatPx();
    return px >= MIN_SUBBEAT_PX * 4 ? 4 : px >= MIN_SUBBEAT_PX * 2 ? 2 : 1;
  };

  return { beatTimes, buildFallbackGrid, gridTimes, snapTime, isZoomedOut, subdivisions };
}
