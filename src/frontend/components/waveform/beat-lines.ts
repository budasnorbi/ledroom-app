import type WaveSurfer from "wavesurfer.js";
import { alphaOf, readThemeColors, withAlpha } from "../../utils/theme";
import TimelinePatched from "../../utils/timeline-patched";

/** Grid lines closer together than GRID_HIDE_PX are hidden, fully shown from GRID_FULL_PX apart. */
const GRID_HIDE_PX = 10;
const GRID_FULL_PX = 40;

type Theme = ReturnType<typeof readThemeColors>;
type TimelinePlugin = ReturnType<typeof TimelinePatched.create>;

/** The timeline plugin drawing the song's bar and beat lines over the waveform. */
export function createBeatLines(
  beats: { offsetMs: number; beatWithinBar: number }[],
  encoderDelayMs: number,
  beatInterval: number,
  timeOffset: number,
  height: number,
  theme: Theme
) {
  return TimelinePatched.create({
    timeInterval: beatInterval,
    height,
    timeOffset,
    // Draw the analysed beats so notches match the snap grid on tempo-changing tracks.
    ticks: beats.length
      ? beats.map((b) => ({
          time: (b.offsetMs - encoderDelayMs) / 1000,
          primary: b.beatWithinBar === 1
        }))
      : undefined,
    primaryLabelInterval: beatInterval * 4,
    secondaryLabelInterval: beatInterval,
    primaryColor: theme.gridBar,
    secondaryColor: theme.gridBeat,
    formatTimeCallback: () => "",
    insertPosition: "beforebegin"
  });
}

/**
 * Two grid layers faded by their on-screen spacing: zooming in shows the bar lines
 * (every 4th beat), then the beat lines.
 * Returns `refade`, for new theme colors.
 */
export function fadeBeatLines(
  ws: WaveSurfer,
  timelinePlugin: TimelinePlugin,
  beatInterval: number,
  pxPerSec: number,
  getTheme: () => Theme
) {
  const gridOpacity = (spacingPx: number) =>
    Math.max(0, Math.min(1, (spacingPx - GRID_HIDE_PX) / (GRID_FULL_PX - GRID_HIDE_PX)));
  let lastMinPxPerSec = pxPerSec;
  const setTimelineOpacity = (minPxPerSec: number) => {
    lastMinPxPerSec = minPxPerSec;
    const theme = getTheme();
    // Use the scale actually drawn: fully zoomed out the waveform is stretched to fit the
    // view, so a smaller requested minPxPerSec must not fade the grid without a visible zoom.
    const duration = ws.getDuration();
    const fitPxPerSec = duration > 0 ? ws.getWidth() / duration : 0;
    const beatPx = Math.max(minPxPerSec, fitPxPerSec) * beatInterval;
    // Theme tokens give each layer its full strength; zoom scales it down.
    const barAlpha = gridOpacity(beatPx * 4) * alphaOf(theme.gridBar);
    const beatAlpha = gridOpacity(beatPx) * alphaOf(theme.gridBeat);
    timelinePlugin.setOptions({
      primaryColor: withAlpha(theme.gridBar, Number(barAlpha.toFixed(3))),
      secondaryColor: withAlpha(theme.gridBeat, Number(beatAlpha.toFixed(3)))
    });
  };

  setTimelineOpacity(pxPerSec);
  ws.on("zoom", setTimelineOpacity);

  return () => setTimelineOpacity(lastMinPxPerSec);
}
