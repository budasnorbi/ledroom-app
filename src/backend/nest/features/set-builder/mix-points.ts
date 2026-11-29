/** rekordbox djmdCue.Kind of hot cue B (the cue after the intro, where a track is mixed in). */
const HOT_CUE_B_KIND = 2;

/** Hot cue B counts as the intro's end only in the first half of a track. */
const MIX_IN_MAX = 0.5;
/** The last hot cue counts as the outro's start only in the last 40% of a track. */
const MIX_OUT_MIN = 0.6;

export interface MixPoints {
  /** Where the track is mixed in (end of the intro), seconds. */
  mixInS: number;
  /** Where the next track takes over (start of the outro), seconds. */
  mixOutS: number;
}

/**
 * Where a track plays on its own in a mix, from its hot cues: from hot cue B (the
 * end of the DJ intro of an extended mix) to the last hot cue (the outro), the
 * rest overlaps the tracks before and after it. Cues outside the plausible range
 * (no B, a B late in the track, no cue in the last 40%) fall back to the start or
 * the end. Null without a length.
 */
export function mixPoints(
  cues: { kind: number; timeS: number }[],
  lengthS: number | null
): MixPoints | null {
  if (!lengthS || lengthS <= 0) return null;
  const b = cues.find((c) => c.kind === HOT_CUE_B_KIND)?.timeS;
  const mixInS = b !== undefined && b > 0 && b < lengthS * MIX_IN_MAX ? b : 0;
  const last = Math.max(-Infinity, ...cues.map((c) => c.timeS));
  const mixOutS = last >= lengthS * MIX_OUT_MIN && last < lengthS && last > mixInS ? last : lengthS;
  return { mixInS, mixOutS };
}
