/**
 * Where the next track comes in on a track: on the downbeat of its mix-out point
 * (its last hot cue, the start of the outro). The player's NEXT marker and the
 * rekordbox XML's NEXT memory cue both sit there.
 *
 * All track times here are rekordbox's (beat grid, hot cues); the decoded audio
 * starts `delayS` earlier (MP3 encoder delay).
 */

export interface GridBeat {
  /** rekordbox time (s). */
  timeS: number;
  /** 1-4: 1 is a downbeat. */
  bar: number;
  bpm: number;
}

export interface TransitionSide {
  /** The beat grid, null when the track has none (not analysed). */
  grid: GridBeat[] | null;
  /** The track's BPM, used without a grid. */
  bpm: number | null;
  lengthS: number;
  /** Hot cue B and the last hot cue (rekordbox time), null when unknown. */
  mix: { mixInS: number; mixOutS: number } | null;
  /** How much earlier the decoded audio starts than rekordbox's time (s). */
  delayS: number;
}

/** Outro length assumed when the hot cues don't mark one. */
const FALLBACK_MIX_BEATS = 32;
/** The last hot cue counts as a mix-out point only this far (s) before the end. */
const MIX_OUT_MARGIN_S = 1;

/** The beat (index) of a grid nearest to a time. */
function nearestBeat(grid: GridBeat[], timeS: number): number {
  let lo = 0;
  let hi = grid.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (grid[mid].timeS < timeS) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(grid[lo - 1].timeS - timeS) <= Math.abs(grid[lo].timeS - timeS)) lo--;
  return lo;
}

/** The downbeat nearest to a time (the time itself without a grid). */
export function snapToDownbeat(grid: GridBeat[] | null, timeS: number): number {
  if (!grid?.length) return timeS;
  const i = nearestBeat(grid, timeS);
  let best: GridBeat | null = null;
  for (let j = Math.max(0, i - 3); j <= Math.min(grid.length - 1, i + 3); j++) {
    const b = grid[j];
    if (b.bar === 1 && (!best || Math.abs(b.timeS - timeS) < Math.abs(best.timeS - timeS)))
      best = b;
  }
  return (best ?? grid[i]).timeS;
}

/** The tempo at a time: the grid's there, else the track's, else 120. */
function bpmAt(side: TransitionSide, timeS: number): number {
  if (side.grid?.length) return side.grid[nearestBeat(side.grid, timeS)].bpm;
  return side.bpm || 120;
}

/** What rekordbox's `getSong` gives for a track: its beat grid and encoder delay. */
export interface SongGrid {
  encoderDelayMs: number;
  beatGrid: { beats: { offsetMs: number; beatWithinBar: number; bpm: number }[] };
}

/** A track as one side of a mix; without its song data (not analysed) no grid. */
export function transitionSide(
  t: { bpm: number | null; lengthS: number | null; mix: TransitionSide["mix"] },
  song: SongGrid | null | undefined
): TransitionSide {
  return {
    bpm: t.bpm,
    lengthS: t.lengthS ?? 0,
    mix: t.mix,
    grid:
      song?.beatGrid.beats.map((b) => ({
        timeS: b.offsetMs / 1000,
        bar: b.beatWithinBar,
        bpm: b.bpm
      })) ?? null,
    delayS: song ? song.encoderDelayMs / 1000 : 0
  };
}

/**
 * Where the next track comes in on this one (rekordbox time): on the downbeat of
 * its last hot cue (the outro's start), else 32 beats before the end. Also where
 * its memory cue for the next track goes.
 */
export function mixOutPoint(a: TransitionSide): number {
  const markedOut = a.mix && a.mix.mixOutS < a.lengthS - MIX_OUT_MARGIN_S ? a.mix.mixOutS : null;
  return snapToDownbeat(
    a.grid,
    markedOut ?? Math.max(0, a.lengthS - FALLBACK_MIX_BEATS * (60 / bpmAt(a, a.lengthS)))
  );
}
