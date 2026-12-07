// the separator must be whitespace: in "energy-5" (a URL slug) the hyphen is not one
const LABELLED_ENERGY = /\benergy\s+[:=-]?\s*(10|[1-9])\b/i;

/**
 * The Mixed In Key energy level (1-10) of a track, from its rekordbox comment.
 * MIK writes just the number ("7"); "Energy 7" is accepted too. Anything else
 * (URLs, "130 Cm", sample-pack notes) is not an energy level: null.
 */
export function parseEnergy(comment: string | null | undefined): number | null {
  if (!comment) return null;
  const s = comment.trim();
  const bare = /^(10|[1-9])$/.exec(s);
  if (bare) return Number(bare[1]);
  const labelled = LABELLED_ENERGY.exec(s);
  return labelled ? Number(labelled[1]) : null;
}

/**
 * The energy from the comment, else from the label tag. The label holds a record
 * label name too, so there only the "Energy N" form counts, never a bare number.
 */
export function trackEnergy(
  comment: string | null | undefined,
  label: string | null | undefined
): number | null {
  const fromComment = parseEnergy(comment);
  if (fromComment !== null) return fromComment;
  const labelled = label ? LABELLED_ENERGY.exec(label) : null;
  return labelled ? Number(labelled[1]) : null;
}
