import { z } from "zod";

/** A look offered for a part: its effect (two at once: "A + B"), and the colors when they were others than the show's. */
const OfferSchema = z.object({
  /** "now" = the look the part had. */
  key: z.string(),
  effect: z.string(),
  colors: z.string().optional()
});

/**
 * What the DJ picked for one part of a song out of a few versions. Kept for good: the next
 * versions, of other songs too, start from what they liked in that kind of part.
 */
export const VersionPickSchema = z.object({
  at: z.string(),
  /** The part's first region. */
  regionId: z.string(),
  /** Kind of part ("Drop", "Break", ...). */
  kind: z.string(),
  /** Key of the offer picked; "none" when they liked none. */
  picked: z.string(),
  offers: z.array(OfferSchema),
  /** Put in the show: the part looks different now and can be picked for again. */
  applied: z.boolean().optional(),
  /** Picked for the DJ, after their taste: it says nothing new about it. */
  auto: z.boolean().optional()
});
export type VersionPick = z.infer<typeof VersionPickSchema>;
