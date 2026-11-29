import {
  formatCamelot,
  keyRelation,
  type KeyMove,
  parseKey
} from "@backend/nest/features/set-builder/camelot";

/** How a move from one key to another feels on the floor. */
const FEEL: Record<KeyMove, string> = {
  same: "Same key: blends seamlessly, the mood stays",
  up1: "+1: smooth lift, a touch brighter and more energy",
  down1: "−1: smooth, settles the energy a little",
  relative: "", // depends on the direction, see below
  diagonal: "", // likewise
  up2: "+2 energy boost: a clear lift, great into a build or a drop",
  down2: "−2: a noticeable drop, cools the floor down",
  "semitone-up": "+7, a semitone up: the big key-change lift, save it for a drop",
  "semitone-down": "−7, a semitone down: deflating, use rarely or over a breakdown",
  clash: "Clashes: mix with a cut, an echo out or over drums only"
};

/**
 * What playing a track in `to` after one in `from` does to the feel, e.g.
 * "+2 energy boost: a clear lift…". Without a key to go from: the key's own
 * colour (minor darker, major brighter). Null for an unknown key.
 */
export function keyFeel(to: string | null, from: string | null): string | null {
  const target = parseKey(to);
  if (!target) return null;
  const source = parseKey(from);
  if (!source) {
    return target.letter === "A"
      ? "Minor: darker, emotional, driving"
      : "Major: brighter, happy, uplifting";
  }
  const { move } = keyRelation(source, target);
  const toMajor = target.letter === "B";
  const text =
    move === "relative"
      ? toMajor
        ? "Relative major: same notes, the mood turns brighter and uplifting"
        : "Relative minor: same notes, the mood turns darker and more emotional"
      : move === "diagonal"
        ? toMajor
          ? "Diagonal: a fresh, brighter colour that still blends"
          : "Diagonal: a softer, moodier colour that still blends"
        : FEEL[move];
  return `${text} (from ${formatCamelot(source)})`;
}
