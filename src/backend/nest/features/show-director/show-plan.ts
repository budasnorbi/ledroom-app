import type { EffectName } from "../led/effect-catalog";
import type { Rgb } from "../led/led.types";

/** A song section as the show generator cuts it (one run of calm, build or drop beats). */
export interface SectionSummary {
  /** Index in the song's section list. */
  index: number;
  kind: "calm" | "build" | "drop";
  startBar: number;
  bars: number;
  /** Mean energy and bass, 0..1 within the song. */
  energy: number;
  bass: number;
  /** Beats inside the section where the music drops out. */
  breaks: number;
  /** Mean energy of each 8-bar part of the section (a drop's look may change between them). */
  partEnergy: number[];
  /**
   * Stem levels per 4 bars, one digit 0-9 each (when the song was split): what
   * plays in the section, e.g. { bass: "0077", vocals: "6633", snare: "2468" }.
   */
  stems?: Record<string, string>;
}

/** Effect settings the director may set: sliders and checkboxes (not speed, not the palette checkbox). */
export type PlanParam = "ix" | "c1" | "c2" | "c3";
export type PlanOption = "o2" | "o3";
/** Curve lanes the director may draw: brightness and the effect sliders (never speed). */
export type PlanCurveParam = "bri" | PlanParam;

/** One look the director chose: an effect with its settings and curves over the region. */
export interface PlanLook {
  effect: string;
  params: Partial<Record<PlanParam, number>>;
  options: Partial<Record<PlanOption, boolean>>;
  /** Curves over the region: points at a share `at` (0..1) of it, `bend` as on the lanes. */
  curves: { param: PlanCurveParam; points: { at: number; v: number; bend: number }[] }[];
}

/** Section kinds as the DJ marks them (song-structure detection mapped onto them). */
export type PhraseKind = "intro" | "calm" | "build" | "drop" | "break" | "outro";

/** A region of a show as the AI refine pass sees it (ai-refine.ts). */
export interface RefineRegion {
  index: number;
  /** The section kind under most of its beats. */
  kind: PhraseKind;
  /** First beat of the grid it starts on, and its length in beats. */
  startBeat: number;
  beats: number;
  /** Mean energy and bass under it, 0..1 within the song. */
  energy: number;
  bass: number;
  /** Stem levels per 4 bars as digits 0-9 (see SectionSummary), when the song was split. */
  stems?: Record<string, string>;
  /** Its look; null while it is still the draft's plain Solid (not set yet). */
  look: PlanLook | null;
  speed: number;
}

/** A region the DJ made for another song: the music under it and its look. */
export interface ExampleRegion {
  kind: PhraseKind;
  beats: number;
  energy: number;
  bass: number;
  look: PlanLook;
  speed: number;
}

/** A song's regions kept as an example of the DJ's taste (newest songs last). */
export interface ShowExample {
  songId: string;
  title: string;
  regions: ExampleRegion[];
}

/** The device's controls of an effect (labels from its fxdata), as the director sees them. */
export interface EffectControlsInfo {
  sliders: { key: PlanParam; label: string }[];
  options: { key: PlanOption; label: string }[];
}

/** What the show director (local LLM) chose for a song; timing stays with the generator. */
export interface ShowPlan {
  /** The song's two colors: main and accent (null: the generator picks them). */
  colors: [Rgb, Rgb] | null;
  /** Hard (strobes, gates) or bright (bursts, color steps) drops. */
  hard: boolean;
  /**
   * Looks per section (calm and drop sections; builds are fixed). A calm
   * section's long cuts and a drop's changes take the looks in turn.
   */
  sections: { index: number; looks: PlanLook[]; speed: number }[];
  /** The director's short reasoning, shown to the user. */
  reason: string;
}

/**
 * Effects the director may choose, with what they look like. Calm looks never
 * flash; drop looks are listed from simpler to harder (an energy rise inside a
 * drop moves on to a harder one). Names match the festival_fx usermod.
 */
export const EFFECT_GUIDE: { name: EffectName; use: "calm" | "drop"; looks: string }[] = [
  { name: "Beat Breathe", use: "calm", looks: "whole strip slowly breathes in and out" },
  {
    name: "Fest Pulse Wave",
    use: "calm",
    looks: "soft band shoots out from the middle on the beat and dims"
  },
  { name: "Beat Fade", use: "calm", looks: "slow fade between the two colors" },
  { name: "Fest Twinkle", use: "calm", looks: "sparse pixels twinkle at random moments" },
  { name: "Fest Scanner", use: "calm", looks: "a head with a tail sweeps back and forth" },
  { name: "Fest Step Chase", use: "calm", looks: "a lit zone steps along the strip on the beat" },
  { name: "Fest Glitter", use: "calm", looks: "random pixels sparkle and fade" },
  { name: "Fest Shutter", use: "calm", looks: "light closes from both ends like blinds" },
  { name: "Beat Running", use: "calm", looks: "smooth waves run along the strip" },
  { name: "Fest Ripple", use: "calm", looks: "a ring spreads from a random point" },
  { name: "Fest Comet", use: "calm", looks: "comet with a long tail lands on the beat" },
  { name: "Beat Scan Dual", use: "calm", looks: "two dots scan from the ends" },
  { name: "Fest Waves", use: "calm", looks: "soft ocean waves of both colors rolling (Pacifica)" },
  { name: "Fest Noise", use: "calm", looks: "drifting cloud of both colors, organic" },
  {
    name: "Fest Sinelon",
    use: "calm",
    looks: "dots swinging with trails, meeting on the downbeat"
  },
  { name: "Fest Phaser", use: "calm", looks: "a soft brightness wave runs along the strip" },
  { name: "Fest Bounce", use: "calm", looks: "balls bouncing off the floor, landing on the beat" },
  {
    name: "Fest Fire",
    use: "calm",
    looks: "flames rising, flaring up on every beat (dark breakdowns)"
  },
  { name: "Fest Gradient", use: "calm", looks: "still color gradient that drifts and breathes" },
  {
    name: "Fest Glow",
    use: "calm",
    looks: "whole strip glows in one color, breathing like a candle"
  },
  { name: "Fest Shimmer", use: "calm", looks: "lit strip with slow shimmering brightness patches" },
  { name: "Fest Sparkle Base", use: "calm", looks: "lit color with sparkles popping on top" },
  { name: "Fest Hue Drift", use: "calm", looks: "the color slowly turns around the color wheel" },
  { name: "Fest Spotlight", use: "calm", looks: "one still pool of light, pulsing on the beat" },
  { name: "Fest Ends", use: "calm", looks: "light at both ends, dark middle, pulsing on the beat" },
  { name: "Fest Stripes", use: "calm", looks: "still stripes, pulsing on the beat" },
  {
    name: "Fest Gate",
    use: "drop",
    looks: "flashes on the drop's own kick and clap rhythm (from the stems), like a sidechain gate"
  },
  { name: "Fest Laser", use: "drop", looks: "two colored beams cross the strip" },
  { name: "Fest Shutter", use: "drop", looks: "hard blinds closing on the beat" },
  { name: "Fest Odd Even", use: "drop", looks: "odd and even pixel groups swap" },
  { name: "Fest Color Step", use: "drop", looks: "whole strip jumps between the two colors" },
  { name: "Fest Color Blocks", use: "drop", looks: "blocks of the two colors rotate" },
  { name: "Fest Pulse Wave", use: "drop", looks: "bright shockwave from the middle on every beat" },
  { name: "Fest Comet", use: "drop", looks: "comets land on every beat" },
  { name: "Fest Bump", use: "drop", looks: "whole strip hits on the beat and decays (blink-like)" },
  { name: "Fest Center Burst", use: "drop", looks: "ring bursts from the center" },
  { name: "Fest Random Zones", use: "drop", looks: "random zones flash" },
  { name: "Fest Step Chase", use: "drop", looks: "fast zone chase" },
  { name: "Fest Alt Strobe", use: "drop", looks: "strobe alternating between the two colors" },
  {
    name: "Fest Stack Strobe",
    use: "drop",
    looks: "strobe splitting into 2, 4, 8 alternating zones"
  },
  { name: "Fest Lightning", use: "drop", looks: "lightning flashes in random zones" },
  { name: "Fest Meteor", use: "drop", looks: "meteors with sparkling tails landing on the beat" },
  { name: "Fest Phaser", use: "drop", looks: "fast brightness waves racing along the strip" },
  { name: "Fest Bounce", use: "drop", looks: "bouncing balls hitting the floor on the beat" },
  { name: "Fest Bars", use: "drop", looks: "bars of both colors snapping one step on every beat" },
  { name: "Fest Heartbeat", use: "drop", looks: "double pulse, kick and clap" },
  {
    name: "Fest Hit Hold",
    use: "drop",
    looks: "whole strip hits in the flash color and holds dimmer between beats"
  },
  {
    name: "Fest Accent",
    use: "drop",
    looks: "soft hits on every beat, a full accent hit on the bar's first beat"
  },
  {
    name: "Fest Gradient Flip",
    use: "drop",
    looks: "two colors on the two halves swapping sides on the beat"
  },
  { name: "Fest White Hit", use: "drop", looks: "the color washes out to white on every beat" },
  {
    name: "Fest Negative",
    use: "drop",
    looks: "the strip flips to its negative colors every beat"
  },
  {
    name: "Fest Blackout",
    use: "drop",
    looks: "lit, then black at the end of each cycle, back with a hit (period: a bar)"
  },
  { name: "Fest Strobe", use: "drop", looks: "full strobe, hardest" }
];

/** Speed factors the director may use (musical only: half, normal, double). */
export const PLAN_SPEEDS = [0.5, 1, 2];
