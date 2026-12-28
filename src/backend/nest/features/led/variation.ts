import { mirrorWindow, type Spread, type StripPlace } from "./canvas";
import { directionMode, effectDef, effectGroup, lookRecipe } from "./effect-catalog";
import type { Rgb, WledDevice, WledEffect } from "./led.types";
import type { StreamSegment } from "./wled.stream";

export type StripVariation = NonNullable<WledDevice["variation"]>;

/** An accent color darker than this (brightest channel) is swapped in part only, black not at all. */
const FULL_SWAP = 32;

/**
 * Main and accent color swapped. A look without an accent (black) keeps its color, or it
 * would go dark; on a curve to black the swap goes back gradually, without a jump.
 */
export function swappedColors([main, second, accent]: WledEffect["col"]): WledEffect["col"] {
  const swap = Math.min(1, Math.max(...accent) / FULL_SWAP);
  const mix = (from: Rgb, to: Rgb) => from.map((c, i) => Math.round(c + (to[i] - c) * swap)) as Rgb;
  return [mix(main, accent), second, mix(accent, main)];
}

/** Whether an effect only travels along the strip or drifts calmly: nothing in it hits on the beat. */
function runsFree(effect: WledEffect): boolean {
  const name = effect.fxName;
  if (!name || !effectDef(name)) return false;
  const group = effectGroup(name);
  if (group === "Calm") return true;
  return (
    (group === "Movement" || group === "Generated: moving") &&
    (lookRecipe(name)?.env ?? "HOLD") === "HOLD" &&
    directionMode(name, effect) === "mirror"
  );
}

/**
 * The share of a cycle a strip runs ahead with this effect: `offset`, in whole beats where
 * the effect hits on the beat (with one beat per cycle the strips hit together). A cycle
 * fitted to its region has no beats to keep to.
 */
export function cycleOffset(effect: WledEffect, offset: number): number {
  const { period, periodFit } = effect;
  if (!offset || !period || periodFit || runsFree(effect)) return offset;
  return Math.round(offset * period) / period;
}

/**
 * A strip's variation of the show (strips around the booth play the same show,
 * each a little different): played backwards, cycles shifted by `offset` of a
 * cycle (see cycleOffset), main and accent color swapped. Applies to streamed segments (festival_fx).
 */
export function withVariation(
  segment: StreamSegment,
  variation: StripVariation | undefined
): StreamSegment {
  if (!segment.effect) return segment;
  const { mirror = false, swapColors = false } = variation ?? {};
  const offset = cycleOffset(segment.effect, variation?.offset ?? 0);
  return {
    ...segment,
    effect: swapColors
      ? { ...segment.effect, col: swappedColors(segment.effect.col) }
      : segment.effect,
    clock:
      segment.clock && offset
        ? { ...segment.clock, position: segment.clock.position + offset }
        : segment.clock,
    // a strip played backwards flips a segment that is mirrored already (direction below 0)
    reverse: mirror !== !!segment.reverse
  };
}

/** The segment with its colors corrected for the strip's LEDs (see StripVariationSchema.white). */
function whiteCorrected(segment: StreamSegment, white: Rgb | undefined): StreamSegment {
  // a darkening layer's colors are no light of their own: what is under it is corrected already
  if (!white || !segment.effect || segment.multiply) return segment;
  const col = segment.effect.col.map((c) => c.map((v, i) => Math.round((v * white[i]) / 255)));
  return { ...segment, effect: { ...segment.effect, col: col as WledEffect["col"] } };
}

/**
 * A strip's live view with its color correction taken back: the stage shows the colors as picked.
 */
export function uncorrected(rgb: Uint8Array, white: Rgb | undefined): Uint8Array {
  if (!white) return rgb;
  return rgb.map((v, i) => Math.min(255, Math.round((v * 255) / white[i % 3])));
}

/**
 * A region's segment as one strip shows it. Spread over the scene, the segment
 * shows its window of the canvas and the strip's variation is left out (but for its color
 * correction): it would break the picture at the seams. Otherwise the strip plays the whole effect, varied,
 * from its far end when it is wired backwards. Effects without a cycle clock keep
 * their own state on the device, so they can't be spread.
 */
export function onStrip(
  segment: StreamSegment,
  spread: Spread | undefined,
  place: StripPlace,
  variation: StripVariation | undefined
): StreamSegment {
  const window = spread && segment.clock ? place[spread] : undefined;
  if (segment.effect && window)
    // backwards runs over the whole canvas, not within each strip
    return whiteCorrected(
      {
        ...segment,
        reverse: undefined,
        window: segment.reverse ? mirrorWindow(window) : window
      },
      variation?.white
    );
  const varied = whiteCorrected(withVariation(segment, variation), variation?.white);
  return segment.effect && place.flip ? { ...varied, reverse: !varied.reverse } : varied;
}

/**
 * Variations that spread a show over `count` strips around the booth: cycles
 * shifted evenly (a chase runs around), every other strip mirrored and with its
 * colors swapped. The first strip plays the show as it is.
 */
export function spreadVariations(count: number): StripVariation[] {
  return Array.from({ length: count }, (_, i) => ({
    mirror: i % 2 === 1,
    offset: count > 1 ? i / count : 0,
    swapColors: i % 2 === 1
  }));
}
