import { audioUse } from "./effect-catalog";
import { AUDIO_FPS, levelWindow, type SongAudio } from "./audio-signals";
import { MAX_AUDIO_SLOTS, type StreamAudio, type StreamSegment } from "./wled.stream";

/** Levels sent per signal with every packet, AUDIO_STEP_MS apart (covers a few lost packets). */
export const AUDIO_FRAMES = 8;
export const AUDIO_STEP_MS = 1000 / AUDIO_FPS;

/** A streamed segment with what its audio settings need: the song's signals and the song time it shows on arrival. */
export interface AudioSegment {
  segment: StreamSegment;
  /** Signals of the song the segment's region belongs to (null: none known). */
  song: SongAudio | null;
  /** Song time (ms) the packet is shown at (the region's song). */
  atMs: number;
  /** Song ms per wall ms (a DJ deck's pitch; 1 = normal speed). */
  rate?: number;
}

/**
 * The segments with their brightness follow (from each effect's `audio`) as slots
 * of one audio block, and that block: the coming levels of every signal followed,
 * per song, time and release. Signals past MAX_AUDIO_SLOTS are left out.
 */
export function withAudio(entries: AudioSegment[]): {
  segments: StreamSegment[];
  audio: StreamAudio;
} {
  const slots: Uint8Array[] = [];
  const keys = new Map<string, number>();
  const songIds = new Map<SongAudio, number>();
  const slotOf = (
    song: SongAudio | null,
    atMs: number,
    rate: number,
    signal: string,
    releaseMs: number
  ) => {
    if (!song) return undefined;
    if (!songIds.has(song)) songIds.set(song, songIds.size);
    const key = `${songIds.get(song)}|${Math.round(atMs)}|${rate}|${signal}|${releaseMs}`;
    let slot = keys.get(key);
    if (slot === undefined) {
      if (slots.length >= MAX_AUDIO_SLOTS) return undefined;
      const lane = song[signal as keyof SongAudio];
      slot = slots.length;
      slots.push(levelWindow(lane, atMs, AUDIO_FRAMES, AUDIO_STEP_MS * rate, releaseMs));
      keys.set(key, slot);
    }
    return slot;
  };
  const segments = entries.map(({ segment, song, atMs, rate = 1 }) => {
    const use = segment.effect && audioUse(segment.effect);
    const slot = use ? slotOf(song, atMs, rate, use.bri.signal, use.releaseMs) : undefined;
    if (!use || slot === undefined) return segment;
    return { ...segment, audio: { bri: { slot, amount: use.bri.amount, floor: use.bri.floor } } };
  });
  return { segments, audio: { stepMs: AUDIO_STEP_MS, slots } };
}
