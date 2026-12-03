import type { SongSettings, WledCatalog } from "@backend/nest/features/led/led.types";
import { makeShow } from "./make-show";
import { queryClient, trpc, trpcClient } from "./trpc";
import { analyseAudio } from "./use-song-structure";
import { mixBands } from "./mix-bands";

/**
 * Where a song's show is in the review: no show yet, generated and waiting to
 * be reviewed, approved, to be generated again (with the user's note), or
 * edited by hand.
 */
export type ReviewState = "none" | "todo" | "approved" | "redo" | "edited";

export const REVIEW_LABELS: Record<ReviewState, string> = {
  none: "No show",
  todo: "To review",
  approved: "Approved",
  redo: "Redo",
  edited: "Edited"
};

/** A song's review state from its region count and its settings. */
export function reviewState(regions: number, settings: SongSettings | undefined): ReviewState {
  if (settings?.review) return settings.review;
  return regions > 0 ? "todo" : "none";
}

/**
 * The songs a batch run generates, in library order: those without a show and
 * those marked for redo. Approved and hand-edited shows are never touched, nor
 * the song open in the editor (its show is being worked on).
 */
export function batchQueue(
  songIds: string[],
  counts: Record<string, number>,
  settings: Record<string, SongSettings>,
  openSongId: string | null
): string[] {
  return songIds.filter((id) => {
    if (id === openSongId) return false;
    const state = reviewState(counts[id] ?? 0, settings[id]);
    return state === "none" || state === "redo";
  });
}

/**
 * The songs loaded on the decks in DJ mode to make a show for now: those without
 * a show, each tried once (a song that failed isn't tried again on every update).
 */
export function autoPrepQueue(
  deckSongIds: (string | null)[],
  counts: Record<string, number>,
  tried: ReadonlySet<string>
): string[] {
  const ids = deckSongIds.filter((id): id is string => !!id && !tried.has(id) && !counts[id]);
  return [...new Set(ids)];
}

/** Sample rate songs are decoded at for the batch (the analysis needs no more). */
const DECODE_RATE = 44100;

export interface BatchInput {
  songIds: string[];
  deviceId: string;
  catalog: Pick<WledCatalog, "effects" | "fxdata" | "palettes">;
  /** Analyse with the songs' stems when they have them. */
  useStems: boolean;
  /** Ask the local AI for every song (minutes a song) instead of the rules alone. */
  useAi: boolean;
  /** After each song: how many are done, and the song's outcome. */
  onProgress: (done: number, songId: string, outcome: BatchOutcome) => void;
  signal: AbortSignal;
}

export type BatchOutcome =
  { ok: true; regions: number; source: string } | { ok: false; error: string };

/**
 * Generates and saves a show for each song, one after the other: decodes its
 * audio, finds its structure (with stems), makes the show like Generate does
 * and replaces the song's regions; the song is then waiting for review. Stops
 * between songs when `signal` aborts.
 */
export async function runBatch(input: BatchInput): Promise<void> {
  let done = 0;
  for (const songId of input.songIds) {
    if (input.signal.aborted) return;
    let outcome: BatchOutcome;
    try {
      outcome = await generateOne(songId, input);
      // a failure here must not end the batch: the song's show is saved, its review state not
      if (outcome.ok) {
        await trpcClient.updateSongSettings.mutate({ songId, review: null, counted: false });
      }
    } catch (error) {
      outcome = { ok: false, error: (error as Error).message || String(error) };
    }
    input.onProgress(++done, songId, outcome);
  }
}

async function generateOne(songId: string, input: BatchInput): Promise<BatchOutcome> {
  const song = await queryClient.fetchQuery(trpc.getSong.queryOptions({ ID: songId }));
  if (!song) return { ok: false, error: "Not in the rekordbox library" };
  if (!song.beatGrid.beats.length || !song.beatGrid.bpm)
    return { ok: false, error: "No beat grid (analyse it in rekordbox)" };
  const res = await fetch(song.url);
  if (!res.ok) return { ok: false, error: "Audio file not found" };
  const context = new OfflineAudioContext(2, DECODE_RATE, DECODE_RATE);
  const audio = await context.decodeAudioData(await res.arrayBuffer());
  const stems = input.useStems
    ? await queryClient
        .fetchQuery(trpc.songStems.queryOptions({ songId }, { staleTime: Infinity }))
        .catch(() => null)
    : null;
  const structure = analyseAudio(audio, song, stems);
  // the mix bands for audio regions (DJ mode plays songs never opened in the editor)
  const known = await queryClient
    .fetchQuery(trpc.songAudio.queryOptions({ songId }))
    .catch(() => null);
  if (known && !known.mix && /^\d+$/.test(songId)) {
    const channels = Array.from({ length: audio.numberOfChannels }, (_, i) =>
      audio.getChannelData(i)
    );
    await trpcClient.saveSongMixBands
      .mutate({ songId, bands: mixBands(channels, audio.sampleRate) })
      .catch(() => undefined);
  }
  const analysis = await queryClient
    .fetchQuery(
      trpc.songAnalysis.queryOptions(
        { title: song.Title ?? "", lengthS: song.Length ?? 0 },
        { staleTime: Infinity }
      )
    )
    .catch(() => null);
  const made = await makeShow({
    songId,
    song,
    structure,
    catalog: input.catalog,
    deviceId: input.deviceId,
    durationMs: audio.duration * 1000,
    bpm: song.beatGrid.bpm,
    analysis,
    useAi: input.useAi,
    cancelled: () => input.signal.aborted
  });
  if (!made) return { ok: false, error: "Stopped" };
  if (!made.regions.length) return { ok: false, error: "Nothing generated" };
  await trpcClient.ledReplaceSongRegions.mutate({ songId, regions: made.regions });
  return { ok: true, regions: made.regions.length, source: made.source };
}
