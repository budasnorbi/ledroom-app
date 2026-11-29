import { stemLane, type StemEnvelopes } from "./song-structure";

/** Melody stems an effect can follow (Demucs: "other" = synths, keys, guitars). */
export type MelodyStem = "other" | "vocals";

/** Frames over which a note's rise is measured (30 ms at 100 per second). */
const RISE_FRAMES = 3;
/** A note starts where the level rises this much (dB) within RISE_FRAMES. */
const RISE_DB = 4;
/** Notes quieter than this (dB below the stem's loud level in the song) are ignored. */
const QUIET_DB = 24;
/** Two notes are at least this far apart (ms): faster rises are one note. */
const MIN_GAP_MS = 90;
/** Share of the frames above the stem's "loud level" (its 95th percentile). */
const LOUD_PERCENTILE = 0.95;

/**
 * Song times (ms, sorted) of the note onsets of a melody stem: where its level
 * envelope (tools/stems, FPS values per second, 0..255 over floorDb..0 dB) rises
 * sharply, loud enough, at least MIN_GAP_MS after the previous note. Empty when
 * the song has no such stem.
 */
export function melodyNotes(env: StemEnvelopes, stem: MelodyStem): number[] {
  const data = stemLane(env, stem, "level");
  if (!data || data.length <= RISE_FRAMES) return [];
  const perDb = 255 / -env.floorDb;
  const sorted = Uint8Array.from(data).sort();
  const loud = sorted[Math.floor((sorted.length - 1) * LOUD_PERCENTILE)];
  const minLevel = loud - QUIET_DB * perDb;
  const minRise = RISE_DB * perDb;
  const minGap = (MIN_GAP_MS / 1000) * env.fps;
  const notes: number[] = [];
  let last = -Infinity;
  for (let i = RISE_FRAMES; i < data.length; i++) {
    let low = data[i - 1];
    for (let k = 2; k <= RISE_FRAMES; k++) low = Math.min(low, data[i - k]);
    if (data[i] - low < minRise || data[i] < minLevel || i - last < minGap) continue;
    // the onset: where the rise began
    notes.push(((i - RISE_FRAMES + 1) / env.fps) * 1000);
    last = i;
  }
  return notes;
}
