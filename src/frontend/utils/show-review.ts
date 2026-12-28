import type { Region } from "@backend/nest/features/led/led.types";
import { regionNoteMessage, type RegionNoteContext } from "./region-note";

/** What the DJ said about a song's show, kept while they look through it (localStorage). */
export interface Review {
  /** The region they are at (undefined: the first one). */
  at?: string;
  /** Regions looked at. */
  seen: string[];
  /** Region id → what they wrote. */
  notes: Record<string, string>;
  /** About the whole show. */
  overall: string;
}

export const EMPTY_REVIEW: Review = { seen: [], notes: {}, overall: "" };

/**
 * What a region's loop repeats. With `barTimesMs` a short one starts a bar or two earlier: a
 * fill or flash looped by itself is a strobe, and says nothing about how it lands.
 */
export function loopSpan({ startMs, endMs }: Region, barTimesMs: number[]) {
  const leadIn = barTimesMs.filter((t) => t < endMs - 1).at(-2) ?? startMs;
  return { startMs: Math.min(startMs, leadIn), endMs };
}

/** The regions to look through: those that play, in the order they are heard. */
export const reviewOrder = (regions: Record<string, Region>): Region[] =>
  Object.values(regions)
    .filter((r) => !r.hidden)
    .sort((a, b) => a.startMs - b.startMs || (a.layer ?? 0) - (b.layer ?? 0));

/** The whole review as one message to paste for Claude. */
export function reviewMessage(
  songId: string,
  title: string,
  regions: Region[],
  review: Review,
  contextOf: (region: Region) => RegionNoteContext
): string {
  const seen = regions.filter((r) => review.seen.includes(r.id));
  const noted = regions.filter((r) => review.notes[r.id]?.trim());
  const blocks = noted.map((r) => {
    const during = regions
      .filter((o) => o.id !== r.id && o.startMs < r.endMs && r.startMs < o.endMs)
      .map((o) => `${o.id} "${o.label}" (layer ${(o.layer ?? 0) + 1})`);
    const note = regionNoteMessage(r, review.notes[r.id], contextOf(r)).split("\n").slice(1);
    if (during.length) note.splice(-2, 0, `Plays together with: ${during.join(", ")}`);
    return note.join("\n");
  });
  return [
    `LEDroom show review · song ${songId} "${title}"\n` +
      `${seen.length} of ${regions.length} regions looked at, ${noted.length} with a note. ` +
      "The ones looked at without a note are fine.",
    review.overall.trim() && `About the whole show: ${review.overall.trim()}`,
    ...blocks
  ]
    .filter(Boolean)
    .join("\n\n");
}
