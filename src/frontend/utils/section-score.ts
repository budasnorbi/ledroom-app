import type { SongStructure } from "./song-structure";

/**
 * How well the detected song structure (song-structure.ts) matches the sections
 * marked by hand (the marking mode, SectionMarks.tsx). Marks are section starts
 * on beats; a section lasts until the next mark. Detected drops, builds and
 * breaks are matched to the marked ones by overlap, and their start / end
 * errors are counted in beats. Used in the app and by tools/section-score.ts.
 */

export const MARK_KINDS = ["intro", "calm", "build", "drop", "break", "outro"] as const;
export type MarkKind = (typeof MARK_KINDS)[number];

/** A section start marked by hand: the beat (0-based, beat grid) it starts on. */
export interface SectionMark {
  beat: number;
  kind: MarkKind;
}

/** Sections scored one by one (calm parts are scored only by the beat agreement). */
const SCORED = ["drop", "build", "break"] as const;
type ScoredKind = (typeof SCORED)[number];

/** A detected section counts as found when it covers at least this share of the marked one. */
const MIN_OVERLAP = 0.5;
/** Start / end errors up to this many beats count as on time. */
export const ON_BEAT = 1;
export const ON_BAR = 4;

/** Label per beat from the marks: before the first mark, the song's intro. */
export function labelsFromMarks(marks: SectionMark[], beats: number): MarkKind[] {
  const labels: MarkKind[] = new Array(beats).fill("intro");
  const sorted = [...marks].sort((a, b) => a.beat - b.beat);
  sorted.forEach((m, i) => {
    const end = Math.min(beats, sorted[i + 1]?.beat ?? beats);
    labels.fill(m.kind, Math.max(0, m.beat), end);
  });
  return labels;
}

/**
 * Label per beat from a detected structure, in the marks' terms: calm before the
 * first build or drop is the intro, calm after the last drop the outro, and
 * quiet beats inside a drop (`gap`) are breaks.
 */
export function labelsFromStructure(s: Pick<SongStructure, "kind" | "gap">): MarkKind[] {
  const first = s.kind.findIndex((k) => k !== "calm");
  const lastDrop = s.kind.lastIndexOf("drop");
  return s.kind.map((k, i) => {
    if (k === "drop") return s.gap[i] ? "break" : "drop";
    if (k === "build") return "build";
    if (first < 0 || i < first) return "intro";
    if (lastDrop >= 0 && i > lastDrop) return "outro";
    return "calm";
  });
}

/** Marks from per-beat labels: one mark where each section starts. */
export function marksFromLabels(labels: MarkKind[]): SectionMark[] {
  const marks: SectionMark[] = [];
  labels.forEach((kind, beat) => {
    if (beat === 0 ? kind !== "intro" : kind !== labels[beat - 1]) marks.push({ beat, kind });
  });
  return marks;
}

interface Span {
  start: number;
  end: number;
}

/** Runs of beats for which `is` holds. */
function spans(labels: MarkKind[], is: (k: MarkKind) => boolean): Span[] {
  const out: Span[] = [];
  for (let b = 0; b < labels.length; ) {
    if (!is(labels[b])) {
      b++;
      continue;
    }
    let e = b;
    while (e < labels.length && is(labels[e])) e++;
    out.push({ start: b, end: e });
    b = e;
  }
  return out;
}

const overlap = (a: Span, b: Span) =>
  Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));

/** One section kind's result in a song (or summed over songs). */
export interface KindScore {
  /** Marked sections. */
  marked: number;
  /** Marked sections the detection found. */
  found: number;
  /** Detected sections with no marked one under them. */
  fake: number;
  /** Found sections whose start is within ON_BEAT / ON_BAR beats. */
  startOnBeat: number;
  startOnBar: number;
  endOnBar: number;
  /** Start errors (detected − marked, beats) of the found sections. */
  startErrors: number[];
  endErrors: number[];
}

export interface SongScore {
  beats: number;
  /** Beats whose detected label equals the marked one. */
  agree: number;
  kinds: Record<ScoredKind, KindScore>;
  /** Where the intro ends (first non-intro beat): detected − marked, beats; null without one. */
  introEndError: number | null;
  /** Where the outro starts: detected − marked, beats; null when either has none. */
  outroStartError: number | null;
}

const emptyKind = (): KindScore => ({
  marked: 0,
  found: 0,
  fake: 0,
  startOnBeat: 0,
  startOnBar: 0,
  endOnBar: 0,
  startErrors: [],
  endErrors: []
});

/** Drops include their breaks (a break doesn't split a drop in two). */
const isKind = (kind: ScoredKind) => (k: MarkKind) =>
  kind === "drop" ? k === "drop" || k === "break" : k === kind;

function scoreKind(truth: MarkKind[], detected: MarkKind[], kind: ScoredKind): KindScore {
  const marked = spans(truth, isKind(kind));
  const found = spans(detected, isKind(kind));
  const score = emptyKind();
  score.marked = marked.length;
  const used = new Set<Span>();
  for (const m of marked) {
    let best: Span | null = null;
    for (const d of found) if (!best || overlap(m, d) > overlap(m, best)) best = d;
    if (!best || overlap(m, best) < MIN_OVERLAP * (m.end - m.start)) continue;
    used.add(best);
    score.found++;
    const startError = best.start - m.start;
    const endError = best.end - m.end;
    score.startErrors.push(startError);
    score.endErrors.push(endError);
    if (Math.abs(startError) <= ON_BEAT) score.startOnBeat++;
    if (Math.abs(startError) <= ON_BAR) score.startOnBar++;
    if (Math.abs(endError) <= ON_BAR) score.endOnBar++;
  }
  score.fake = found.filter((d) => !used.has(d) && !marked.some((m) => overlap(m, d) > 0)).length;
  return score;
}

/** Scores the detected labels against the marked ones (same beat grid, same length). */
export function scoreSong(truth: MarkKind[], detected: MarkKind[]): SongScore {
  const beats = Math.min(truth.length, detected.length);
  const t = truth.slice(0, beats);
  const d = detected.slice(0, beats);
  let agree = 0;
  for (let i = 0; i < beats; i++) if (t[i] === d[i]) agree++;
  const introEnd = (labels: MarkKind[]) => {
    const i = labels.findIndex((k) => k !== "intro");
    return i > 0 ? i : null;
  };
  const outroStart = (labels: MarkKind[]) => {
    const i = labels.indexOf("outro");
    return i >= 0 ? i : null;
  };
  const diff = (a: number | null, b: number | null) => (a === null || b === null ? null : a - b);
  return {
    beats,
    agree,
    kinds: {
      drop: scoreKind(t, d, "drop"),
      build: scoreKind(t, d, "build"),
      break: scoreKind(t, d, "break")
    },
    introEndError: diff(introEnd(d), introEnd(t)),
    outroStartError: diff(outroStart(d), outroStart(t))
  };
}

/** Sums song scores (for the whole marked set). */
export function sumScores(scores: SongScore[]): SongScore {
  const total: SongScore = {
    beats: 0,
    agree: 0,
    kinds: { drop: emptyKind(), build: emptyKind(), break: emptyKind() },
    introEndError: null,
    outroStartError: null
  };
  for (const s of scores) {
    total.beats += s.beats;
    total.agree += s.agree;
    for (const kind of SCORED) {
      const a = total.kinds[kind];
      const b = s.kinds[kind];
      a.marked += b.marked;
      a.found += b.found;
      a.fake += b.fake;
      a.startOnBeat += b.startOnBeat;
      a.startOnBar += b.startOnBar;
      a.endOnBar += b.endOnBar;
      a.startErrors.push(...b.startErrors);
      a.endErrors.push(...b.endErrors);
    }
  }
  return total;
}

const KIND_NAMES: Record<ScoredKind, string> = { drop: "Drops", build: "Builds", break: "Breaks" };

/** One line per section kind, e.g. "Drops 3/4 found, 1 fake · start on beat 2/3, on bar 3/3 · end on bar 2/3". */
export function describeScore(s: SongScore): string[] {
  const lines = [`Beats labelled right: ${s.beats ? Math.round((100 * s.agree) / s.beats) : 0}%`];
  for (const kind of SCORED) {
    const k = s.kinds[kind];
    if (!k.marked && !k.fake) continue;
    lines.push(
      `${KIND_NAMES[kind]} ${k.found}/${k.marked} found, ${k.fake} fake` +
        (k.found
          ? ` · start on beat ${k.startOnBeat}/${k.found}, on bar ${k.startOnBar}/${k.found}` +
            ` · end on bar ${k.endOnBar}/${k.found}`
          : "")
    );
  }
  if (s.introEndError !== null) lines.push(`Intro end off by ${s.introEndError} beats`);
  if (s.outroStartError !== null) lines.push(`Outro start off by ${s.outroStartError} beats`);
  return lines;
}
