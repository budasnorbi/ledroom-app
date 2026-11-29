import z from "zod";

export const BeatSchema = z.object({
  beatWithinBar: z.number(),
  bpm: z.number(),
  offsetMs: z.number()
});

export type Beat = z.infer<typeof BeatSchema>;

export const BeatGridSchema = z.object({
  startOffsetMs: z.number(),
  bpm: z.number(),
  totalBeats: z.number(),
  beats: z.array(BeatSchema),
  encoderDelayMs: z.number()
});

export type BeatGrid = z.infer<typeof BeatGridSchema>;
