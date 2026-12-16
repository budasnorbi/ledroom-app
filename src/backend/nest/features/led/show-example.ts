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
  /** Stem levels per 4 bars as digits 0-9, when the song was split, e.g. { bass: "0077" }. */
  stems?: Record<string, string>;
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
  stems?: Record<string, string>;
  look: PlanLook;
  speed: number;
}

/** A song's regions as the DJ made them (newest songs last). */
export interface ShowExample {
  songId: string;
  title: string;
  regions: ExampleRegion[];
}

/** The device's controls of an effect (labels from its fxdata). */
export interface EffectControlsInfo {
  sliders: { key: PlanParam; label: string }[];
  options: { key: PlanOption; label: string }[];
}

/** Speed factors a clock effect's period is logged as (musical only: half, normal, double). */
export const PLAN_SPEEDS = [0.5, 1, 2];
