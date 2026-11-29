import z from "zod";
import type { MixPoints } from "./mix-points";

/** The phase playlists in rekordbox that place a track in the night's flow. */
export const PHASES = ["warmup", "building", "peak", "hard"] as const;
export const PhaseSchema = z.enum(PHASES);
export type Phase = z.infer<typeof PhaseSchema>;

/** rekordbox playlist name of each phase (matched ignoring case, anywhere in the tree). */
export const PHASE_PLAYLISTS: Record<Phase, string> = {
  warmup: "Warmup",
  building: "Building",
  peak: "Peak",
  hard: "Hard"
};

/** A collection track with what the set builder mixes by. */
export interface LibraryTrack {
  id: string;
  title: string;
  artist: string | null;
  genre: string | null;
  bpm: number | null;
  /** The key as rekordbox stores it. */
  key: string | null;
  /** The key on the Camelot wheel ("8A"), null when unknown. */
  camelot: string | null;
  /** Mixed In Key energy 1-10 (from the comment, else "Energy N" in the label tag), null when missing. */
  energy: number | null;
  /** Phase playlists the track is in, in flow order. */
  phases: Phase[];
  lengthS: number | null;
  /**
   * Where it is mixed in and out (hot cue B to the last hot cue): the part that
   * plays on its own in a mix. Null without a length.
   */
  mix: MixPoints | null;
  rating: number | null;
  /** Absolute path of the audio file (dragged out to rekordbox). */
  filePath: string;
  /** `audio:///` URL for the preview player. */
  url: string;
  /** `image:///` URL of the artwork, or null. */
  imageUrl: string | null;
}

export const ScenarioSchema = z.enum([
  "normal",
  "surprise-hard",
  "energy-up",
  "energy-down",
  "key-jump",
  "bpm-ramp"
]);
export type Scenario = z.infer<typeof ScenarioSchema>;

export const RecommendOptionsSchema = z.object({
  /** The track the next one has to follow (the selected one, else the set's last); null: nothing to follow. */
  lastId: z.string().nullable(),
  /**
   * The track after the insert point, when a track goes into the middle of the
   * set: candidates that also lead well into it score higher.
   */
  nextId: z.string().nullable().default(null),
  criteria: z.object({ bpm: z.boolean(), key: z.boolean(), energy: z.boolean() }),
  /** Largest tempo difference (%) still shown, half / double time included. */
  bpmTolerancePct: z.number().min(0.5).max(20),
  scenario: ScenarioSchema,
  /**
   * Only tracks in one of these phase playlists (empty: any). The surprise
   * scenario ignores it: it always jumps into Hard.
   */
  phases: z.array(PhaseSchema).default([]),
  /** Energy the next track should have (the drawn target curve), null: follow the last. */
  targetEnergy: z.number().min(1).max(10).nullable(),
  /** BPM ramp scenario: where the tempo heads, and how far one track moves it. */
  rampTargetBpm: z.number().min(60).max(200).nullable(),
  rampStepBpm: z.number().min(0.5).max(10),
  /** Tracks already in the set. */
  excludeIds: z.array(z.string()),
  limit: z.number().int().min(1).max(200)
});
export type RecommendOptions = z.infer<typeof RecommendOptionsSchema>;

export interface Reason {
  /** "next": how it leads into the track after it (an insert in the middle of the set). */
  kind: "bpm" | "key" | "energy" | "phase" | "next";
  label: string;
  /** Whether it speaks for the track (false: a compromise the scenario allowed). */
  good: boolean;
}

export interface Recommendation {
  track: LibraryTrack;
  /** 0 … 1, higher is a better next track. */
  score: number;
  reasons: Reason[];
}

/** One hot cue of a track, on the audio's own time (encoder delay applied). */
export interface HotCue {
  /** 0 = A … 7 = H. */
  slot: number;
  label: string;
  timeS: number;
  comment: string | null;
}

/** A target energy per set slot (null: no target there). */
export const TargetCurveSchema = z.array(z.number().min(1).max(10).nullable()).max(500);

export interface DjSetSummary {
  id: string;
  name: string;
  createdAt: number;
  trackCount: number;
}

export interface DjSet {
  id: string;
  name: string;
  createdAt: number;
  trackIds: string[];
  target: (number | null)[];
}
