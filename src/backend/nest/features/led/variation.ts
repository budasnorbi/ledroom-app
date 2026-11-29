import type { WledDevice } from "./led.types";
import type { StreamSegment } from "./wled.stream";

export type StripVariation = NonNullable<WledDevice["variation"]>;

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
  const [c0, c1, c2] = segment.effect.col;
  return {
    ...segment,
    effect: swapColors ? { ...segment.effect, col: [c2, c1, c0] } : segment.effect,
    clock:
      segment.clock && offset
        ? { ...segment.clock, position: segment.clock.position + offset }
        : segment.clock,
    // a strip played backwards flips a segment that is mirrored already (direction below 0)
    reverse: mirror !== !!segment.reverse
  };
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
