import z from "zod";

// Mood 1 – High Energy (typical for EDM/electronic)
export enum Mood {
  Intro1 = "Intro 1",
  Intro2 = "Intro 2",
  Up1 = "Up 1",
  Up2 = "Up 2",
  Up3 = "Up 3",
  Down = "Down",
  Chorus1 = "Chorus 1",
  Chorus2 = "Chorus 2",
  Outro1 = "Outro 1",
  Outro2 = "Outro 2",

  // Mood 2 – Mid Energy (song-like structure)
  Intro = "Intro",
  Verse1 = "Verse 1",
  Verse2 = "Verse 2",
  Verse3 = "Verse 3",
  Verse4 = "Verse 4",
  Verse5 = "Verse 5",
  Verse6 = "Verse 6",
  Bridge = "Bridge",
  Chorus = "Chorus",
  Outro = "Outro"
}

export enum Mood {
  High = 1,
  Mid = 2,
  Low = 3
}

const PhraseSchmea = z.object({
  index: z.number(),
  beat: z.number(),
  kind: z.number(),
  k1: z.number(),
  k2: z.number(),
  b: z.number(),
  beat2: z.number(),
  beat3: z.number(),
  beat4: z.number(),
  k3: z.number(),
  fill: z.number(),
  beatFill: z.number()
});

export type Phrase = z.infer<typeof PhraseSchmea>;

export const LabelSchema = z.object({
  name: z.enum(Mood).nullable(),
  beat: z.number(),
  barStart: z.number()
});

export type Label = z.infer<typeof LabelSchema>;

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
