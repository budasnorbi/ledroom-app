import { barPhase } from "@backend/nest/features/led/automation";
import { takesColorsByPalette, type EffectName } from "@backend/nest/features/led/effect-catalog";
import type {
  Automation,
  EffectTaste,
  Keyframe,
  Region as LedRegion,
  Rgb,
  WledEffect
} from "@backend/nest/features/led/led.types";
import type {
  PlanLook,
  SectionSummary,
  ShowPlan
} from "@backend/nest/features/show-director/show-plan";
import type { SongAnalysis } from "@backend/nest/features/song-analysis/song-analysis.service";
import type { LearnedTaste } from "./learned-taste";
import { cleanPair } from "./song-palette";
import type { SectionKind, SongStructure, StemBeats } from "./song-structure";
import { DEFAULT_WLED_EFFECT, effectWithDefaults } from "./wled-fxdata";
import { defaultClockPeriod, isClockEffect, PERIOD_SHAPES } from "./wled-timing";

/**
 * Rule-based light show for a song, from its structure (song-structure.ts:
 * calm / build / drop per beat) and its character (AudioMuse-AI export):
 * - the second half repeats the first: all drops share a look, calm parts
 *   start with the same looks;
 * - calm parts: long ones take turns between looks, brightness follows the energy, speed
 *   (half, normal, double) the part's mean energy;
 * - build-up: fill-up rising, then a strobe speeding up for 16 beats, then a
 *   last bar of fast flickering zones;
 * - drop: a one-beat flash in the song's color, then hard (strobes, gates) or
 *   bright (bursts, color steps) looks taking turns every 8 bars; breaks inside
 *   the drop get a burst of the song's colors and white.
 * Effects play the song's main color on black (white only in breaks): the user's
 * own, else from its cover art when it has a colorful one, else the director's or
 * the rules'.
 * Without AudioMuse data, the song id picks style and colors. The same song
 * always gives the same show.
 */

export interface ShowInput {
  songId: string;
  /** Device whose effect list is used; the regions play on all strips. */
  deviceId: string;
  durationMs: number;
  bpm: number;
  /** Song time (ms) of every beat of the grid. */
  beatMs: number[];
  /** Index of the grid's first downbeat: effect cycles line up with the bars from there. */
  firstBar: number;
  structure: SongStructure;
  /** Device catalog: effect names and fxdata by effect id, palette names by id. */
  effects: string[];
  fxdata: string[];
  palettes: string[];
  analysis: SongAnalysis | null;
  /** Colors and looks from the show director (local LLM); the rules fill in the rest. */
  plan?: ShowPlan | null;
  /** The song's colors from its cover art (cover-colors.ts): they win over the plan's and the rules'. */
  coverColors?: [Rgb, Rgb] | null;
  /** The colors the user picked for the song: used as they are, over all others. */
  songPalette?: [Rgb, Rgb] | null;
  /** The user's taste: favorite effects come up more often, banned ones never (except in builds). */
  taste?: EffectTaste | null;
  /** What the user's edits taught (learned-taste.ts): liked looks come up more, disliked ones less. */
  learned?: LearnedTaste | null;
}

/** An effect choice: effect name and cycle length in beats. */
export interface Look {
  name: string;
  period?: number;
  /** The director's settings and curves for this look (rule looks have none). */
  planned?: PlanLook;
  /** Kick Flash: Fest Gate playing this one-bar 16-step drum pattern (bit 0 = first 16th). */
  pattern?: number;
}

/** A look of the rules below: the effect must be one the app knows (compile-time checked). */
type RuleLook = Look & { name: EffectName };

/** A 16th counts as a drum hit in a drop's pattern from this rise (0..1) on. */
const HIT_RISE = 0.15;
/** ... and when it hits in at least this share of the drop's bars. */
const PATTERN_SHARE = 0.5;
/** Kick Flash: Gate on 16th notes, 16 steps (one bar) per pattern. */
const KICK_FLASH: RuleLook = { name: "Fest Gate", period: 1 / 4 };
/** Stem Meter: a level meter filling from the start of the strip, driven by a curve. */
const METER_LOOK: RuleLook = { name: "Fest Meter", period: 1 };
/** Stem Meter: calm parts where the vocal stem is at least this loud follow it with Fest Meter. */
const METER_VOCALS = 0.55;
/** Meter fill range: vocal 0 → min, 1 → max (0..255). */
const METER_RANGE: [number, number] = [40, 255];

/** Drop looks, from simpler to harder: a song's drops take them in turn. */
const HARD_DROP: RuleLook[] = [
  { name: "Fest Gate", period: 4 },
  { name: "Fest Laser", period: 1 },
  { name: "Fest Shutter", period: 1 },
  { name: "Fest Odd Even", period: 1 / 2 },
  { name: "Fest Step Chase", period: 1 / 2 },
  { name: "Fest Random Zones", period: 1 / 2 },
  { name: "Fest Alt Strobe", period: 1 / 2 },
  { name: "Fest Stack Strobe", period: 1 / 4 },
  { name: "Fest Lightning", period: 1 },
  { name: "Fest Meteor", period: 1 },
  { name: "Fest Phaser", period: 1 / 2 },
  { name: "Fest Negative", period: 1 },
  { name: "Fest Strobe", period: 1 / 4 }
];
const BRIGHT_DROP: RuleLook[] = [
  { name: "Fest Color Step", period: 1 },
  { name: "Fest Color Blocks", period: 1 },
  { name: "Fest Pulse Wave", period: 1 },
  { name: "Fest Comet", period: 1 },
  { name: "Fest Bump", period: 1 },
  { name: "Fest Center Burst", period: 1 },
  { name: "Fest Random Zones", period: 1 / 2 },
  { name: "Fest Bounce", period: 1 },
  { name: "Fest Bars", period: 1 },
  { name: "Fest Heartbeat", period: 1 },
  { name: "Fest Hit Hold", period: 1 },
  { name: "Fest Accent", period: 1 },
  { name: "Fest Gradient Flip", period: 1 },
  { name: "Fest White Hit", period: 1 },
  { name: "Fest Strobe", period: 1 / 2 }
];
/** Calm looks by energy: quiet parts glow, livelier ones move (no flashing). */
const CALM_QUIET: RuleLook[] = [
  { name: "Beat Breathe", period: 4 },
  { name: "Fest Pulse Wave", period: 2 },
  { name: "Beat Fade", period: 8 },
  { name: "Fest Twinkle", period: 4 },
  { name: "Fest Waves", period: 8 },
  { name: "Fest Noise", period: 4 },
  { name: "Fest Gradient", period: 4 },
  { name: "Fest Glow", period: 4 },
  { name: "Fest Shimmer", period: 4 },
  { name: "Fest Hue Drift", period: 2 }
];
const CALM_LIVELY: RuleLook[] = [
  { name: "Fest Scanner", period: 2 },
  { name: "Fest Step Chase", period: 2 },
  { name: "Fest Glitter", period: 1 },
  { name: "Fest Shutter", period: 2 },
  { name: "Beat Running", period: 2 },
  { name: "Fest Ripple", period: 2 },
  { name: "Fest Comet", period: 2 },
  { name: "Fest Sinelon", period: 4 },
  { name: "Fest Phaser", period: 2 },
  { name: "Fest Bounce", period: 2 },
  { name: "Fest Fire", period: 2 },
  { name: "Beat Scan Dual", period: 4 },
  { name: "Fest Sparkle Base", period: 1 },
  { name: "Fest Spotlight", period: 1 },
  { name: "Fest Stripes", period: 1 },
  { name: "Fest Ends", period: 1 }
];
/** Calm parts below this mean energy use the quiet looks. */
const QUIET_ENERGY = 0.45;

/** The riser's first speed (log2 beats: -1 = 1/2 beat); it doubles from there to 1/16. */
const RISER_START = -1;
/** Build-up: riser beats before the last bar, last-bar beats before the drop. */
const STROBE_BEATS = 16;
const LAST_BAR_BEATS = 4;
/** The build's last bar: fast, and unlike the riser's strobe (the two colors flicker in zones). */
const LAST_BAR_LOOK: RuleLook = { name: "Fest Random Zones", period: 1 / 16 };
/** Energy is summarized per 8 bars of a section for the show director. */
const DROP_PART_BEATS = 32;
/** Breaks inside drops: fast color steps through a colorful palette. */
const BREAK_LOOK: RuleLook = { name: "Fest Color Step", period: 1 / 4 };
/** Break looks when the user banned Color Step: the first one not banned. */
const BREAK_FALLBACKS: RuleLook[] = [
  { name: "Fest Glitter", period: 1 / 4 },
  { name: "Fest Random Zones", period: 1 / 4 },
  { name: "Fest Strobe", period: 1 / 4 }
];
/** White: allowed in every song besides its two colors and black. */
const WHITE: Rgb = [255, 255, 255];
/**
 * No look plays longer than this (beats, 8 bars): calm parts are cut at a block
 * boundary once they get this long, drops every 8 bars from their start, and
 * the parts take turns between the section's looks.
 */
const CALM_MAX_BEATS = 32;
const DROP_PART_LOOK_BEATS = 32;
/** Calm brightness range: energy 0 → min, 1 → max. */
const CALM_BRI: [number, number] = [40, 230];
/** Quiet calm parts below this energy run at half speed; any calm part above the other at double. */
const SLOW_ENERGY = 0.35;
const FAST_ENERGY = 0.75;

/** Hues (degrees) per color family; the song's key picks one. */
const HARD_HUES = [0, 330, 15, 280];
const BRIGHT_HUES = [40, 185, 95, 320, 200];
const CALM_HUES = [220, 265, 170];

/** Circle-of-fifths position of a key: neighbouring keys get neighbouring colors. */
const FIFTHS = ["C", "G", "D", "A", "E", "B", "F#", "C#", "G#", "D#", "A#", "F"];
const FLATS: Record<string, string> = { Db: "C#", Eb: "D#", Gb: "F#", Ab: "G#", Bb: "A#" };

/** Small deterministic random generator (mulberry32) seeded from a string. */
function seeded(text: string): () => number {
  let a = 0;
  for (let i = 0; i < text.length; i++) a = (Math.imul(a, 31) + text.charCodeAt(i)) | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hsv(h: number, s: number, v: number): Rgb {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))));
  };
  return [f(5), f(3), f(1)];
}

/**
 * The song's main and accent color: hard songs (aggressive) get reds and purples,
 * bright ones (happy, party) warm and fresh hues, calm ones (relaxed, sad) blues.
 */
export function songColors(analysis: SongAnalysis | null, random: () => number): [Rgb, Rgb] {
  let hues = BRIGHT_HUES;
  let pick = random();
  if (analysis) {
    const r = analysis.featureRanks;
    const hard = r.aggressive - (r.happy + r.party) / 2;
    const calm = (r.relaxed + r.sad) / 2 - analysis.energyRank;
    hues = calm > 0.25 ? CALM_HUES : hard > 0.1 ? HARD_HUES : BRIGHT_HUES;
    const key = analysis.key ? (FLATS[analysis.key] ?? analysis.key) : null;
    const fifth = key ? FIFTHS.indexOf(key) : -1;
    if (fifth >= 0) pick = (fifth + (analysis.scale === "minor" ? 0.5 : 0)) / FIFTHS.length;
  }
  const hue = hues[Math.floor(pick * hues.length) % hues.length];
  // accent: a strong contrast, a little off the complement so it doesn't look flat
  return [hsv(hue, 1, 1), hsv((hue + 150) % 360, 0.85, 1)];
}

const mean = (xs: number[], from: number, to: number) => {
  let s = 0;
  for (let i = from; i < to; i++) s += xs[i];
  return to > from ? s / (to - from) : 0;
};

/** Runs of equal values: [start, end) per run. */
function runs<T>(values: T[]): { value: T; start: number; end: number }[] {
  const out: { value: T; start: number; end: number }[] = [];
  values.forEach((value, i) => {
    const last = out[out.length - 1];
    if (last && last.value === value) last.end = i + 1;
    else out.push({ value, start: i, end: i + 1 });
  });
  return out;
}

/**
 * Speed steps of a build's comets over `beats`: half of it at one cycle per bar,
 * half of the rest per half bar, the remainder per beat. Every step is a whole
 * number of cycles, so the cycles stay on the beat through each speed change.
 */
export function buildSteps(beats: number): { from: number; period: number }[] {
  const bar = Math.floor(beats / 2 / 4) * 4;
  const half = Math.floor((beats - bar) / 2 / 2) * 2;
  const steps = [
    { from: 0, period: 4, length: bar },
    { from: bar, period: 2, length: half },
    { from: bar + half, period: 1, length: beats - bar - half }
  ];
  return steps.filter((s) => s.length > 0).map(({ from, period }) => ({ from, period }));
}

/**
 * A song uses its two colors only (plus black and white): palette effects get a
 * palette of just the effect's colors, never a rainbow. `palettes` = the
 * device's palette names.
 */
export function withSongColorsOnly(
  effect: WledEffect,
  name: string,
  palettes: string[]
): WledEffect {
  const colorsOnly = palettes.indexOf("* Colors Only");
  if (!takesColorsByPalette(name) || colorsOnly < 0) return effect;
  const col = effect.col;
  return {
    ...effect,
    pal: colorsOnly,
    // their palette steps through every color: a black one would be a blank frame
    col: col[1].every((v) => v === 0) ? [col[0], col[2], col[0]] : col
  };
}

/**
 * The colors of a generated effect: the song's main color, the others (the
 * effect's second and third color) black.
 */
export function generatedColors(main: Rgb): [Rgb, Rgb, Rgb] {
  return [main, [0, 0, 0], [0, 0, 0]];
}

/**
 * The song's two colors as a rules show (no director) gets them: the user's own,
 * else the cover's or the rules', cleaned up for LEDs.
 */
export function songPair(
  songId: string,
  analysis: SongAnalysis | null,
  coverColors?: [Rgb, Rgb] | null,
  songPalette?: [Rgb, Rgb] | null
): [Rgb, Rgb] {
  if (songPalette) return songPalette;
  const rules = songColors(analysis, seeded(songId));
  return cleanPair(coverColors ?? rules, seeded(`${songId}|colors`)());
}

/** The cycle length (beats) a look normally runs at: its pool's, else the effect's starting period. */
export function lookPeriod(name: string): number {
  const pooled = [CALM_QUIET, CALM_LIVELY, HARD_DROP, BRIGHT_DROP]
    .flat()
    .find((l) => l.name === name);
  return pooled?.period ?? defaultClockPeriod(name);
}

/** Stem levels of beats [from, to) per 4 bars, one digit 0-9 each, per lane. */
export function stemDigits(stems: StemBeats, from: number, to: number): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [lane, values] of Object.entries(stems)) {
    let digits = "";
    for (let b = from; b < to; b += 16)
      digits += Math.round(mean(values, b, Math.min(to, b + 16)) * 9);
    out[lane] = digits;
  }
  return out;
}

/** The song's sections as the generator cuts them, summarized for the show director. */
export function describeSections(
  structure: SongStructure,
  beats = structure.kind.length
): SectionSummary[] {
  return runs(structure.kind.slice(0, beats)).map((run, index) => {
    const partEnergy: number[] = [];
    for (let p = run.start; p < run.end; p += DROP_PART_BEATS)
      partEnergy.push(mean(structure.energy, p, Math.min(run.end, p + DROP_PART_BEATS)));
    return {
      index,
      kind: run.value,
      startBar: Math.floor(run.start / 4) + 1,
      bars: Math.round((run.end - run.start) / 4),
      energy: mean(structure.energy, run.start, run.end),
      bass: mean(structure.bass, run.start, run.end),
      breaks: structure.gap.slice(run.start, run.end).filter(Boolean).length,
      partEnergy,
      stems: structure.stems && stemDigits(structure.stems, run.start, run.end)
    };
  });
}

/**
 * The looks with every favorite in twice, the copy half the list later, so a
 * song's looks (taken in turn) come back to favorites more often but never twice
 * in a row.
 */
export function favoredTwice(looks: Look[], favorites: Set<string>): Look[] {
  let out = [...looks];
  const half = Math.ceil((looks.length + 1) / 2);
  for (const l of looks) {
    if (!favorites.has(l.name)) continue;
    const at = out.indexOf(l) + half;
    const next = [...out.slice(0, at), { ...l }, ...out.slice(at)];
    // looks are taken in turn, round and round: no look right after itself
    const repeats = next.some((x, i) => x.name === next[(i + 1) % next.length].name);
    if (!repeats) out = next;
  }
  return out;
}

/** Regions for the whole song (empty without a beat grid). */
export function generateShow(input: ShowInput): LedRegion[] {
  const { songId, deviceId, durationMs, bpm, beatMs, structure, effects, fxdata, analysis } = input;
  const beats = Math.min(beatMs.length, structure.kind.length);
  if (!beats || !bpm) return [];
  const { plan } = input;
  const random = seeded(songId);
  const banned = new Set(input.taste?.bans ?? []);
  const favorites = new Set(input.taste?.favorites ?? []);
  /** On the device and not banned by the user. */
  const usable = (name: string) => effects.includes(name) && !banned.has(name);
  const ruleColors = songColors(analysis, random);
  // chosen colors are cleaned up for LEDs (song-palette.ts); the user's own stay as picked
  const [main] =
    input.songPalette ??
    cleanPair(input.coverColors ?? plan?.colors ?? ruleColors, seeded(`${songId}|colors`)());
  const black: Rgb = [0, 0, 0];
  /** Effects play the song's main color; their other colors are black (see generatedColors). */
  const col = generatedColors(main);
  const ruleHard = analysis
    ? analysis.featureRanks.aggressive >=
      (analysis.featureRanks.happy + analysis.featureRanks.party) / 2
    : random() < 0.5;
  const hard = plan ? plan.hard : ruleHard;
  /**
   * The director's looks for a section (in the device's effect list), with the
   * periods the pools give them (or the effect's starting period), sped up or
   * slowed down by its speed; null: the rules choose.
   */
  const planLooks = (index: number, pools: Look[][]): Look[] | null => {
    const choice = plan?.sections.find((s) => s.index === index);
    if (!choice) return null;
    const looks = choice.looks
      .filter((l) => usable(l.effect))
      .map((planned) => {
        const name = planned.effect;
        const pooled = pools.flat().find((l) => l.name === name);
        return {
          name,
          period: (pooled?.period ?? defaultClockPeriod(name)) / choice.speed,
          planned
        };
      });
    return looks.length ? looks : null;
  };
  /** A look's effect with the director's settings applied. */
  const withSettings = (effect: WledEffect, look: Look): WledEffect =>
    look.planned ? { ...effect, ...look.planned.params, ...look.planned.options } : effect;
  /** The director's curves of a look over beats [from, to), as lanes. */
  const curvesOf = (look: Look, from: number, to: number): Automation => {
    const lengthMs = timeOf(to) - timeOf(from);
    return Object.fromEntries(
      (look.planned?.curves ?? []).map((c) => [
        c.param,
        c.points.map((p) => ({ t: p.at * lengthMs, v: p.v, bend: p.bend }))
      ])
    );
  };
  /**
   * A pool's looks for a section kind: usable ones, the ones the user's edits
   * disliked left out (while two or more remain), favorites and liked ones twice.
   */
  const available = (looks: Look[], kind: SectionKind) => {
    const usableLooks = looks.filter((l) => usable(l.name));
    const learned = input.learned?.[kind];
    const kept = usableLooks.filter((l) => !learned?.disliked.includes(l.name));
    const liked = new Set([...favorites, ...(learned?.liked ?? [])]);
    return favoredTwice(kept.length >= 2 ? kept : usableLooks, liked);
  };
  const ruleDropLooks = available(hard ? HARD_DROP : BRIGHT_DROP, "drop");
  const rotate = <T>(xs: T[]) => {
    const k = xs.length ? Math.floor(random() * xs.length) : 0;
    return [...xs.slice(k), ...xs.slice(0, k)];
  };
  const quietLooks = rotate(available(CALM_QUIET, "calm"));
  const livelyLooks = rotate(available(CALM_LIVELY, "calm"));
  const timeOf = (beat: number) => (beat < beats ? beatMs[beat] : durationMs);

  const regions: LedRegion[] = [];
  const add = (
    label: string,
    from: number,
    to: number,
    effect: WledEffect,
    automation?: Automation
  ) => {
    const startMs = timeOf(from);
    const endMs = Math.min(durationMs, timeOf(to));
    if (endMs - startMs < 100) return;
    // cycles follow the song's bars, also for regions starting mid-bar (after a hit
    // or a break); effects fitted to their region or with a period curve start fresh
    if (effect.clock && effect.period && !effect.periodFit && !automation?.period)
      effect = { ...effect, phase: barPhase(from - input.firstBar, effect.period) };
    regions.push({
      id: crypto.randomUUID(),
      songId,
      label,
      startMs,
      endMs,
      deviceId,
      segId: 0,
      allStrips: true,
      effect,
      automation: automation && Object.keys(automation).length ? automation : undefined
    });
  };
  /** A look's effect with its defaults, colors and period (null when the device lacks it). */
  const effectOf = (name: string, col: [Rgb, Rgb, Rgb], period = 1): WledEffect | null => {
    const id = effects.indexOf(name);
    if (id < 0) return null;
    let effect: WledEffect = {
      ...effectWithDefaults(fxdata[id], id, { ...DEFAULT_WLED_EFFECT, col }),
      bri: 255
    };
    // a song uses its two colors only (plus black and white): palette effects get a
    // palette of just the effect's colors, never a rainbow
    effect = withSongColorsOnly(effect, name, input.palettes);
    if (isClockEffect(name)) effect = { ...effect, clock: true, period };
    return effect;
  };
  const solid = (color: Rgb) => effectOf("Solid", [color, black, black]);

  let drops = 0;
  // A song's second half repeats its first: every drop gets the same look (picked
  // per song), and every calm part starts with the same looks of its pool.
  const dropLook = Math.floor(random() * Math.max(1, ruleDropLooks.length));
  const sections = runs(structure.kind.slice(0, beats));
  sections.forEach((section, index) => {
    const { start, end } = section;
    const afterDrop = sections.slice(0, index).some((s) => s.value === "drop");
    if (section.value === "calm")
      addCalm(
        start,
        end,
        afterDrop,
        index === sections.length - 1,
        planLooks(index, [CALM_QUIET, CALM_LIVELY])
      );
    else if (section.value === "build") addBuild(start, end);
    else
      addDrop(start, end, sections[index - 1]?.value, planLooks(index, [HARD_DROP, BRIGHT_DROP]));
  });
  return regions;

  /**
   * The one-bar drum pattern (16 steps, bit 0 = the bar's first 16th) of beats
   * [from, to) from the stems: a step is on when the kick or the snare / clap
   * hits there in at least half of the bars. A hit is a rise peak, so a long
   * attack spread over two 16ths counts once. Null without stems, for fewer than
   * 2 bars, or for a pattern that would not read as a rhythm.
   */
  function drumPattern(from: number, to: number): number | null {
    const steps = structure.steps;
    if (!steps) return null;
    const strength = (i: number) => Math.max(steps.kick[i] ?? 0, steps.snare[i] ?? 0);
    const counts = new Array<number>(16).fill(0);
    let bars = 0;
    let bar = input.firstBar + Math.ceil((from - input.firstBar) / 4) * 4;
    for (; bar + 4 <= to; bar += 4, bars++) {
      for (let k = 0; k < 16; k++) {
        const i = bar * 4 + k;
        const v = strength(i);
        if (v >= HIT_RISE && v >= strength(i - 1) && v > strength(i + 1)) counts[k]++;
      }
    }
    if (bars < 2) return null;
    let pattern = 0;
    counts.forEach((c, k) => {
      if (c >= bars * PATTERN_SHARE) pattern |= 1 << k;
    });
    const hits = counts.filter((c) => c >= bars * PATTERN_SHARE).length;
    return hits >= 2 && hits <= 12 ? pattern : null;
  }

  /**
   * A Kick Flash region's Gate effect: the drop's pattern turned so the region's
   * first 16th plays the bar step it falls on (regions start on any beat).
   */
  function gatePattern(effect: WledEffect, look: Look, from: number): WledEffect {
    if (look.pattern === undefined) return effect;
    const offset = ((((from - input.firstBar) % 4) + 4) % 4) * 4;
    const turned = ((look.pattern >>> offset) | (look.pattern << (16 - offset))) & 0xffff;
    return { ...effect, c1: turned & 0xff, c2: turned >>> 8, c3: 16 };
  }

  /** Stem Meter's fill curve for beats [from, to): the vocal level, one point per beat. Null where the vocal is weak. */
  function vocalMeter(from: number, to: number): Keyframe[] | null {
    const vocals = structure.stems?.vocals;
    if (!vocals || !usable(METER_LOOK.name) || mean(vocals, from, to) < METER_VOCALS) return null;
    const keys: Keyframe[] = [];
    const t0 = timeOf(from);
    for (let b = from; b < to; b++) {
      const v = Math.round(METER_RANGE[0] + vocals[b] * (METER_RANGE[1] - METER_RANGE[0]));
      if (!keys.length || Math.abs(v - (keys[keys.length - 1].v as number)) >= 6)
        keys.push({ t: timeOf(b) - t0, v, bend: 0 });
    }
    return keys.length > 1 ? keys : null;
  }

  /** The next look of its pool per calm part (and per long cut); brightness and speed follow its energy bar by bar. */
  function addCalm(
    start: number,
    end: number,
    afterDrop: boolean,
    last: boolean,
    planned: Look[] | null
  ) {
    const energy = mean(structure.energy, start, end);
    const quiet = energy < QUIET_ENERGY;
    const pool = planned ?? (quiet ? quietLooks : livelyLooks);
    if (!pool.length) return;
    const name = !afterDrop ? "Intro" : last ? "Outro" : "Break";
    // long calm parts are cut at section boundaries, so regions stay editable
    const cuts = [start];
    for (const b of structure.boundaries) {
      if (b > start && b < end && b - cuts[cuts.length - 1] >= CALM_MAX_BEATS) cuts.push(b);
    }
    cuts.push(end);
    for (let i = 0; i + 1 < cuts.length; i++) {
      // long calm parts take turns between looks, every calm part starting alike;
      // where the vocal stem is strong a level meter follows it (Stem Meter)
      const vocal = vocalMeter(cuts[i], cuts[i + 1]);
      const look = !planned && vocal ? METER_LOOK : pool[i % pool.length];
      // speed by energy, in musical steps only (×2, ÷2), so the effect stays on the beat;
      // the director's looks come with their speed
      const e = mean(structure.energy, cuts[i], cuts[i + 1]);
      const speed = planned ? 1 : quiet && e < SLOW_ENERGY ? 2 : e > FAST_ENERGY ? 1 / 2 : 1;
      const base = effectOf(look.name, col, (look.period ?? 1) * speed);
      const effect = base && withSettings(base, look);
      if (!effect) return;
      const label = i ? `${name} · ${i + 1}` : name;
      // the director's curves replace the energy-following brightness where given
      add(label, cuts[i], cuts[i + 1], effect, {
        ...followEnergy(cuts[i], cuts[i + 1]),
        ...curvesOf(look, cuts[i], cuts[i + 1]),
        ...(look === METER_LOOK && vocal ? { ix: vocal } : {})
      });
    }
  }

  /** Brightness curve from the energy, one point per bar. */
  function followEnergy(from: number, to: number): Automation {
    const bri: Keyframe[] = [];
    const t0 = timeOf(from);
    for (let b = from; b < to; b += 4) {
      const e = mean(structure.energy, b, Math.min(to, b + 4));
      const v = Math.round(CALM_BRI[0] + e * (CALM_BRI[1] - CALM_BRI[0]));
      if (!bri.length || Math.abs(v - (bri[bri.length - 1].v as number)) >= 8)
        bri.push({ t: timeOf(b) - t0, v, bend: 0 });
    }
    return bri.length > 1 ? { bri } : {};
  }

  /** Brightness from `a` to `b` over beats [from, to). */
  function ramp(from: number, to: number, a: number, b: number): Automation {
    return {
      bri: [
        { t: 0, v: a, bend: 0.3 },
        { t: timeOf(to) - timeOf(from), v: b, bend: 0 }
      ]
    };
  }

  /** Comets speeding up, strobe speeding up for 16 beats, a last bar of fast flickering zones. */
  function addBuild(start: number, end: number) {
    const dark = Math.max(start, end - LAST_BAR_BEATS);
    const strobe = Math.max(start, dark - STROBE_BEATS);
    const comet = effectOf("Fest Comet", col);
    if (comet && strobe > start) {
      // comets from both ends meet in the middle on the beat, speed doubling in steps
      const period = buildSteps(strobe - start).map((step) => ({
        t: timeOf(start + step.from) - timeOf(start),
        v: Math.log2(step.period),
        bend: 0
      }));
      add(
        "Build",
        start,
        strobe,
        { ...comet, o2: true, period: 4 },
        { period, ...ramp(start, strobe, 100, 255) }
      );
    }
    const flash = effectOf("Fest Strobe", col, 2 ** RISER_START);
    const riser = PERIOD_SHAPES.find((s) => s.id === "riser");
    if (flash && riser && dark > strobe) {
      const lengthMs = timeOf(dark) - timeOf(strobe);
      const period = riser
        .points(RISER_START)
        .map((p) => ({ t: p.at * lengthMs, v: p.v, bend: p.bend }));
      add("Riser", strobe, dark, flash, { period, ...ramp(strobe, dark, 160, 255) });
    }
    const last = effectOf(LAST_BAR_LOOK.name, col, LAST_BAR_LOOK.period);
    if (last) add("Last bar", dark, end, last);
  }

  /**
   * A flash in the song's color on the drop's first beat, then 8-bar parts taking
   * turns between the drop's looks. Breaks inside get a burst of the song's
   * colors and white.
   */
  function addDrop(
    start: number,
    end: number,
    before: SectionKind | undefined,
    planned: Look[] | null
  ) {
    drops++;
    let dropLooks = planned ?? ruleDropLooks;
    const name = `Drop ${drops}`;
    let from = start;
    const hit = solid(main);
    if (before && hit && end - start > 4) {
      add(`${name} hit`, start, start + 1, hit);
      from = start + 1;
    }
    // with stems, the drop's own drum rhythm: a Gate (Kick Flash) flashing exactly
    // on its kicks and claps takes turns with the drop look; the director's Gate
    // plays that rhythm too
    const pattern = drumPattern(from, end);
    if (pattern !== null && planned) {
      for (const l of planned)
        if (l.name === KICK_FLASH.name) Object.assign(l, KICK_FLASH, { pattern });
    }
    const next = (dropLook + 1) % Math.max(1, dropLooks.length);
    let turns = planned ? planned.map((_, i) => i) : [dropLook, next];
    if (pattern !== null && !planned && usable(KICK_FLASH.name)) {
      const flash = { ...KICK_FLASH, pattern };
      // the song's drop look is a Gate already: it plays the rhythm, the next look takes turns
      if (dropLooks[dropLook]?.name === KICK_FLASH.name) {
        dropLooks = [flash, dropLooks[next]];
      } else {
        dropLooks = [dropLooks[dropLook], flash];
      }
      turns = [0, 1];
    }
    // 8-bar parts taking turns between the drop's looks: the director's, or the
    // song's two drop looks (with stems one of them Kick Flash), the same in every drop
    const parts: { from: number; to: number; look: number }[] = [];
    for (let p = start, k = 0; p < end; p += DROP_PART_LOOK_BEATS, k++) {
      parts.push({
        from: Math.max(p, from),
        to: Math.min(end, p + DROP_PART_LOOK_BEATS),
        look: turns[k % turns.length]
      });
    }

    let count = 0;
    for (const part of parts) {
      const l = dropLooks[part.look];
      const base = l ? effectOf(l.name, col, l.period) : null;
      const effect = base && withSettings(base, l);
      if (!effect) continue;
      // breaks cut the part
      let b = part.from;
      while (b < part.to) {
        let e = b;
        while (e < part.to && !structure.gap[e]) e++;
        if (e > b) {
          count++;
          const label = count > 1 ? `${name} · ${count}` : name;
          add(label, b, e, gatePattern(effect, l, b), curvesOf(l, b, e));
        }
        let g = e;
        while (g < part.to && structure.gap[g]) g++;
        if (g > e) addBreak(e, g);
        b = g;
      }
    }
  }

  /** A burst for a break: fast steps between the song's main color and white. */
  function addBreak(from: number, to: number) {
    const look = [BREAK_LOOK, ...BREAK_FALLBACKS].find((l) => usable(l.name)) ?? BREAK_LOOK;
    const effect = effectOf(look.name, [main, WHITE, main], look.period);
    if (effect) add("Break", from, to, effect);
  }
}
