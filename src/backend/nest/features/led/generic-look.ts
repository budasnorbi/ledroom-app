import type { Phrase } from "../rekordbox-analysis-parser/anlz-phrases";
import type { EffectName } from "./effect-catalog";
import { DEFAULT_WLED_EFFECT, effectWithDefaults } from "./effect-defaults";
import { Rgb, WledCatalog, WledEffect } from "./led.types";

/**
 * DJ mode look for a song without a show. It follows rekordbox's phrases: slow clouds in the
 * quiet parts, a pulse on the beat in grooves, a meter filling up over a build, hits on every
 * beat in the drop. Without phrases it is a groove, and a drop while one is guessed (DropGuess).
 */
export type SectionKind = "intro" | "quiet" | "groove" | "build" | "drop" | "outro";

/** A part of the song, in beats of the grid (0 = the first). */
export interface Section {
  kind: SectionKind;
  from: number;
  to: number;
}

const KIND_OF: Record<Phrase["kind"], SectionKind> = {
  intro: "intro",
  down: "quiet",
  bridge: "quiet",
  verse: "groove",
  up: "groove",
  chorus: "drop",
  outro: "outro"
};

/**
 * The song's sections from its phrases; neighbours of one kind are one section. "Up" phrases
 * that lead into a chorus are one build, others a groove.
 */
export function sectionsOf(phrases: readonly Phrase[]): Section[] {
  const out: Section[] = [];
  phrases.forEach((p, i) => {
    const next = phrases.slice(i).find((n) => n.kind !== "up");
    const kind = p.kind === "up" && next?.kind === "chorus" ? "build" : KIND_OF[p.kind];
    const last = out.at(-1);
    if (last?.kind === kind) last.to = p.endBeat - 1;
    else out.push({ kind, from: p.beat - 1, to: p.endBeat - 1 });
  });
  return out;
}

/** The section at `beat`; before the first and after the last one it is theirs. */
export function sectionAt(sections: readonly Section[], beat: number): Section | undefined {
  return sections.findLast((s) => beat >= s.from) ?? sections[0];
}

/** The drop's two colors change places this often (beats), so a long one is not one look. */
const DROP_SWAP_BEATS = 32;

interface GenericLook {
  name: EffectName;
  /** Beats per cycle. */
  period: number;
  bri: number;
  set?: Partial<WledEffect>;
}

/** The look at `done` (0..1) of its section. Brightness: quiet parts about 20 % light, drops most. */
function lookOf(kind: SectionKind, done: number): GenericLook {
  const clouds = (bri: number): GenericLook => ({ name: "Fest Clouds", period: 8, bri });
  switch (kind) {
    case "intro":
      return clouds(80 * done);
    case "outro":
      return clouds(80 * (1 - done));
    case "quiet":
      return clouds(80);
    case "groove":
      return GROOVE;
    case "build":
      return {
        name: "Fest Meter",
        period: 1,
        bri: 110 + 60 * done,
        set: { ix: Math.round(40 + 215 * done), c1: 40, c2: 120 }
      };
    case "drop":
      return { name: "Fest Bump", period: 1, bri: 255, set: { ix: 24 } };
  }
}
const GROOVE: GenericLook = { name: "Fest Bump", period: 2, bri: 150, set: { ix: 32 } };

/**
 * The generic effect at `beat` of `section` on a device's effect list, in the song's two
 * colors (null when the device lacks it).
 */
export function genericEffect(
  catalog: Pick<WledCatalog, "effects" | "fxdata">,
  section: Section,
  beat: number,
  [main, accent]: readonly [Rgb, Rgb]
): WledEffect | null {
  const { kind, from, to } = section;
  const done = Math.max(0, Math.min(1, (beat - from) / (to - from)));
  let look = lookOf(kind, done);
  if (!catalog.effects.includes(look.name)) look = GROOVE; // an older firmware
  const id = catalog.effects.indexOf(look.name);
  if (id < 0) return null;
  const swapped = kind === "drop" && Math.floor((beat - from) / DROP_SWAP_BEATS) % 2 === 1;
  const color = swapped || kind === "build" ? accent : main;
  const col: WledEffect["col"] = [color, [0, 0, 0], [0, 0, 0]];
  return {
    ...effectWithDefaults(catalog.fxdata[id], id, { ...DEFAULT_WLED_EFFECT, col }),
    ...look.set,
    bri: Math.round(look.bri),
    clock: true,
    period: look.period
  };
}

/** Low EQ below this counts as the bass cut away (0..1, 0.5 = center). */
export const BASS_CUT = 0.2;
/** Low EQ back above this after a cut: the bass is in again (gap = hysteresis). */
export const BASS_BACK = 0.4;
/** A cut shorter than this (ms) is a quick swipe, not a build-up. */
export const BASS_CUT_MIN_MS = 2000;
/** How long a guessed drop lasts, in beats (8 bars). */
export const DROP_GUESS_BEATS = 32;

/**
 * Guesses drops of a deck from its low EQ knob, since rekordbox doesn't report
 * how loud the music is: DJs cut the bass during a build-up and bring it back
 * on the drop. A drop is guessed when the bass comes back after being cut for a
 * while; it lasts DROP_GUESS_BEATS, or until the bass is cut again.
 */
export class DropGuess {
  private cutSince: number | null = null;
  private dropUntil = 0;

  /** Feed the knob (NaN when unknown) at wall time `now` (ms); true while in a drop. */
  update(low: number, now: number, beatMs: number): boolean {
    if (Number.isFinite(low)) {
      if (low < BASS_CUT) {
        this.cutSince ??= now;
        this.dropUntil = 0;
      } else if (low >= BASS_BACK && this.cutSince !== null) {
        if (now - this.cutSince >= BASS_CUT_MIN_MS)
          this.dropUntil = now + DROP_GUESS_BEATS * beatMs;
        this.cutSince = null;
      }
    }
    return now < this.dropUntil;
  }
}
