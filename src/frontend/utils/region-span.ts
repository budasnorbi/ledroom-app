/** Song time as m:ss.s. */
export function formatSongTime(ms: number): string {
  // round to tenths first, so 59.99 s carries into 1:00.0 instead of showing 0:60.0
  const tenths = Math.max(0, Math.round(ms / 100));
  const m = Math.floor(tenths / 600);
  return `${m}:${((tenths % 600) / 10).toFixed(1).padStart(4, "0")}`;
}

/** Slack (ms) for a region edge on a bar line: snapped edges sit within a frame of it. */
const EDGE_SLACK_MS = 20;

/**
 * A region's length in bars (by the song's bar lines, so tempo changes count) and
 * its times, e.g. "4 bars · 1:02.3–1:09.8". Without bar lines, just the times.
 */
export function regionSpanText(
  region: { startMs: number; endMs: number },
  barTimesMs: readonly number[]
): string {
  const times = `${formatSongTime(region.startMs)}–${formatSongTime(region.endMs)}`;
  if (barTimesMs.length < 2) return times;
  const from = region.startMs - EDGE_SLACK_MS;
  const to = region.endMs - EDGE_SLACK_MS;
  const bars = barTimesMs.filter((t) => t >= from && t < to).length;
  // shorter than a bar and between two bar lines
  if (bars === 0) return `under 1 bar · ${times}`;
  return `${bars} bar${bars === 1 ? "" : "s"} · ${times}`;
}
