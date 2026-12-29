/**
 * The shows the DJ made, logged with the music under each region (show-log.ts):
 * training data for a future model that learns the DJ's looks.
 */

/** Effect settings logged per look: sliders and checkboxes (not speed, not the palette checkbox). */
export type PlanParam = "ix" | "c1" | "c2" | "c3";
export type PlanOption = "o2" | "o3";
/** Curve lanes logged per look: brightness and the effect sliders (never speed). */
export type PlanCurveParam = "bri" | PlanParam;

/** A region's look: an effect with its settings and curves over the region. */
export interface PlanLook {
  effect: string;
  params: Partial<Record<PlanParam, number>>;
  options: Partial<Record<PlanOption, boolean>>;
  /** Curves over the region: points at a share `at` (0..1) of it, `bend` as on the lanes. */
  curves: { param: PlanCurveParam; points: { at: number; v: number; bend: number }[] }[];
}

/** Section kinds as the DJ marks them (song-structure detection mapped onto them). */
export type PhraseKind = "intro" | "calm" | "build" | "drop" | "break" | "outro";

/** A region of a show with the music under it. */
export interface ShowRegion {
  index: number;
  /** The section kind under most of its beats. */
  kind: PhraseKind;
  /** First beat of the grid it starts on, and its length in beats. */
  startBeat: number;
  beats: number;
  /** Mean energy and bass under it, 0..1 within the song. */
  energy: number;
  bass: number;
  /** rekordbox's phrase under most of its beats ("Up 1", "Chorus 1"); absent when not analysed. */
  phrase?: string;
  /** Beats from that phrase's start to the region's start (negative: it starts before). */
  phraseBeat?: number;
  /** It plays over the phrase's fill-in (rekordbox's fill beats before the next phrase). */
  fill?: boolean;
  /** Its look; null while it is a plain Solid (not set yet). */
  look: PlanLook | null;
  speed: number;
}

/** A region the DJ made: the music under it and its look. */
export interface ExampleRegion {
  kind: PhraseKind;
  startBeat?: number;
  beats: number;
  energy: number;
  bass: number;
  phrase?: string;
  phraseBeat?: number;
  fill?: boolean;
  look: PlanLook;
  speed: number;
}

/** A song's regions as the DJ made them (newest songs last). */
export interface ShowExample {
  songId: string;
  title: string;
  regions: ExampleRegion[];
  /**
   * The show generator's version of the song, when it made one: with `regions`
   * it is a correction pair (what the generator made, what the DJ kept).
   */
  generated?: { at: string; regions: ExampleRegion[] };
}

/** A show as tools/show-gen wrote it (song data "generatedShows"). */
export interface GeneratedShow {
  /** When it was written (ISO time). */
  at: string;
  /** The regions as written, linked copies unresolved. */
  regions: unknown[];
  /** Why each region looks as it does, and the song's design choices, as the generator said. */
  reasons?: unknown[];
  design?: unknown;
  /** The effects of the song's shows before this one, latest first, when it was asked for as another one. */
  takes?: string[][];
  /** The shows before it, latest first: Ctrl+Z after "Another show" brings one back. */
  earlier?: Omit<GeneratedShow, "earlier" | "takes">[];
}

/** The generated show the song's regions `now` come from: `stored`, or after Ctrl+Z one before it. */
export function showBehind(stored: GeneratedShow, now: readonly { id: string }[]): GeneratedShow {
  if (!stored.earlier?.length) return stored;
  const ids = new Set(now.map((r) => r.id));
  // the share of its own regions: parts the DJ changed keep the ids they had in a show before
  const shared = ({ regions }: Pick<GeneratedShow, "regions">) =>
    regions.filter((r) => ids.has((r as { id: string }).id)).length / regions.length;
  return [stored, ...stored.earlier].reduce((a, b) => (shared(b) > shared(a) ? b : a));
}

/** The device's controls of an effect (labels from its fxdata). */
export interface EffectControlsInfo {
  sliders: { key: PlanParam; label: string }[];
  options: { key: PlanOption; label: string }[];
}

/** Speed factors a clock effect's period is logged as (musical only: half, normal, double). */
export const PLAN_SPEEDS = [0.5, 1, 2];
