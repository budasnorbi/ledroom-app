import type { EffectName } from "./effect-catalog";
import { DEFAULT_WLED_EFFECT, effectWithDefaults } from "./effect-defaults";
import { Rgb, WledCatalog, WledEffect } from "./led.types";

interface GenericLook {
  name: EffectName;
  period: number;
  bri: number;
}

/**
 * DJ mode look for a song without a show: a calm pulse on the beat, and a drop
 * look while a drop is guessed (see DropGuess).
 */
export const GENERIC_CALM: GenericLook = { name: "Fest Pulse Wave", period: 2, bri: 150 };
export const GENERIC_DROP: GenericLook = { name: "Fest Bump", period: 1, bri: 255 };
const GENERIC_COLORS: [Rgb, Rgb, Rgb] = [
  [0, 90, 255],
  [0, 0, 0],
  [170, 0, 255]
];

/** The generic calm or drop effect on a device's effect list (null when it lacks it). */
export function genericEffect(
  catalog: Pick<WledCatalog, "effects" | "fxdata">,
  drop: boolean
): WledEffect | null {
  const look = drop ? GENERIC_DROP : GENERIC_CALM;
  const id = catalog.effects.indexOf(look.name);
  if (id < 0) return null;
  return {
    ...effectWithDefaults(catalog.fxdata[id], id, { ...DEFAULT_WLED_EFFECT, col: GENERIC_COLORS }),
    bri: look.bri,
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
