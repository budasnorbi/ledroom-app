import { mirrorWindow, type Spread, type StripPlace } from "./canvas";
import type { WledDevice, WledEffect } from "./led.types";
import type { StreamSegment } from "./wled.stream";

export type StripVariation = NonNullable<WledDevice["variation"]>;

/** Main and accent color swapped; a look without an accent (black) keeps its color, or it would go dark. */
export function swappedColors(col: WledEffect["col"]): WledEffect["col"] {
  const [main, second, accent] = col;
  return accent.some((c) => c > 0) ? [accent, second, main] : col;
}

/**
 * A strip's variation of the show (strips around the booth play the same show,
 * each a little different): played backwards, cycles shifted by `offset` of a
 * cycle, main and accent color swapped. Applies to streamed segments (festival_fx).
 */
export function withVariation(
  segment: StreamSegment,
  variation: StripVariation | undefined
): StreamSegment {
  if (!segment.effect) return segment;
  const { mirror = false, offset = 0, swapColors = false } = variation ?? {};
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

/**
 * A region's segment as one strip shows it. Spread over the scene, the segment
 * shows its window of the canvas and the strip's variation is left out: it would
 * break the picture at the seams. Otherwise the strip plays the whole effect, varied,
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
    return {
      ...segment,
      reverse: undefined,
      window: segment.reverse ? mirrorWindow(window) : window
    };
  const varied = withVariation(segment, variation);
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
