/**
 * A song's beats over its time: a point where the tempo changes, in order, each running
 * to the next one. A song with one tempo has one point. Times are song ms (decoded audio,
 * encoder delay removed); before the first point its tempo counts backwards.
 */
export type Tempo = readonly TempoPoint[];
interface TempoPoint {
  ms: number;
  /** Beats since the first one. */
  beat: number;
  /** Length of a beat from here on (ms). */
  beatMs: number;
  /** The BPM rekordbox shows from here on; a beat moved by hand is longer or shorter than that. */
  bpm: number;
}

export const steadyTempo = (beatMs: number, firstBeatMs = 0): Tempo => [
  { ms: firstBeatMs, beat: 0, beatMs, bpm: 60000 / beatMs }
];

/** A beat this far (ms) from where the tempo before it puts it starts a new point. */
const DRIFT_MS = 5;

/** The tempo of a rekordbox beat grid. */
export function tempoOf(grid: {
  bpm: number;
  startOffsetMs?: number;
  beats: { offsetMs: number; bpm?: number }[];
  encoderDelayMs: number;
}): Tempo {
  const points: TempoPoint[] = [];
  const add = (beat: number) => {
    const { offsetMs, bpm = grid.bpm } = grid.beats[beat];
    const ms = offsetMs - grid.encoderDelayMs;
    const last = points[points.length - 1];
    if (bpm && (!last || ms > last.ms)) points.push({ ms, beat, beatMs: 60000 / bpm, bpm });
  };
  grid.beats.forEach((b, beat) => {
    const last = points[points.length - 1];
    if (!last) return add(beat);
    // beats are uneven within one BPM too: a grid moved by hand, rekordbox's own rounding
    const expected = last.ms + (beat - last.beat) * last.beatMs;
    const drifted = Math.abs(b.offsetMs - grid.encoderDelayMs - expected) > DRIFT_MS;
    if (drifted) add(beat - 1); // the beats up to there are where they were expected
    if (drifted || (b.bpm && b.bpm !== grid.beats[beat - 1].bpm)) add(beat);
  });
  if (points.length < 2) {
    const first = grid.startOffsetMs ?? grid.beats[0]?.offsetMs ?? 0;
    return steadyTempo(60000 / (grid.bpm || 120), first - grid.encoderDelayMs);
  }
  // from beat to beat rather than by the rounded BPM, so the beats never drift apart
  return points.map((p, i) => {
    const next = points[i + 1];
    return next ? { ...p, beatMs: (next.ms - p.ms) / (next.beat - p.beat) } : p;
  });
}

function pointAt(tempo: Tempo, ms: number): TempoPoint {
  let lo = 0;
  let hi = tempo.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    // a change looked up as "region start + time in it" may round to just before it
    if (tempo[mid].ms <= ms + 1e-6) lo = mid;
    else hi = mid - 1;
  }
  return tempo[lo];
}

/** Length of a beat at song time `ms`. */
export const beatMsAt = (tempo: Tempo, ms: number): number => pointAt(tempo, ms).beatMs;

/** The BPM rekordbox shows at song time `ms`, unpitched. */
export const bpmAt = (tempo: Tempo, ms: number): number => pointAt(tempo, ms).bpm;

/** Beats (with their fraction) from the song's first one to song time `ms`. */
export function beatsAt(tempo: Tempo, ms: number): number {
  const p = pointAt(tempo, ms);
  return p.beat + (ms - p.ms) / p.beatMs;
}

/** Beats between two song times. */
export const beatsBetween = (tempo: Tempo, from: number, to: number): number =>
  tempo.length === 1 ? (to - from) / tempo[0].beatMs : beatsAt(tempo, to) - beatsAt(tempo, from);

/** Song times in between where the tempo changes. */
export const tempoChanges = (tempo: Tempo, from: number, to: number): number[] =>
  tempo.slice(1).flatMap((p) => (p.ms > from && p.ms < to ? [p.ms] : []));

/** The mean tempo of a stretch of the song (null: no grid). */
export function bpmOver(
  grid: { bpm: number | null; tempo?: Tempo | null },
  { startMs, endMs }: { startMs: number; endMs: number }
): number | null {
  if (!grid.bpm || !grid.tempo || grid.tempo.length === 1 || endMs <= startMs) return grid.bpm;
  return (beatsBetween(grid.tempo, startMs, endMs) * 60000) / (endMs - startMs);
}
