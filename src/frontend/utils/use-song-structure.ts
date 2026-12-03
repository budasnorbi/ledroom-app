import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useWavesurferStore } from "../store/wavesurfer.store";
import {
  beatFeatures,
  detectStructure,
  drumSteps,
  SongStructure,
  StemEnvelopes,
  stemBeats
} from "./song-structure";
import { trpc } from "./trpc";

/** Structures of recently opened songs, with and without stems (the analysis takes a moment). */
const cache = new Map<string, SongStructure>();
const CACHE_SIZE = 16;
/** Decoded audio this much longer or shorter (s) than rekordbox's length is another song. */
const MAX_LENGTH_DIFF_S = 2;
/** Songs whose stems were found. */
const stemsAvailable = new Set<string>();

/** Cache key: the song, analysed with its stems or without (no stems). */
const keyOf = (songId: string, withStems: boolean) => `${songId}|${withStems ? "stems" : "mix"}`;
/** Whether a song's structure is analysed with stems: whenever it has them. */
const withStemsOf = (songId: string) => stemsAvailable.has(songId);

/** A song's structure as analysed, if it was analysed already. */
export const cachedSongStructure = (songId: string): SongStructure | null =>
  cache.get(keyOf(songId, withStemsOf(songId))) ?? null;

/**
 * A song's structure from its decoded audio and beat grid, with its stems when
 * given (null: from the mix alone).
 */
export function analyseAudio(
  audio: AudioBuffer,
  song: {
    beatGrid: { beats: { offsetMs: number; beatWithinBar: number }[] };
    encoderDelayMs: number;
  },
  stems: StemEnvelopes | null | undefined
): SongStructure {
  const beatMs = song.beatGrid.beats.map((b) => b.offsetMs - song.encoderDelayMs);
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) =>
    audio.getChannelData(i)
  );
  const features = beatFeatures(channels, audio.sampleRate, beatMs);
  // blocks are counted from the grid's first downbeat
  const firstBar = Math.max(
    0,
    song.beatGrid.beats.findIndex((b) => b.beatWithinBar === 1)
  );
  const result = detectStructure(features, firstBar, stems ? stemBeats(stems, beatMs) : null);
  if (stems) result.steps = drumSteps(stems, beatMs) ?? undefined;
  return result;
}

/**
 * The loaded song's structure (calm / build / drop per beat), computed from the
 * waveform's decoded audio once it is ready, with the song's stems when it has
 * them; null until then.
 */
export function useSongStructure(songId: string): SongStructure | null {
  const ws = useWavesurferStore((s) => s.ws);
  const song = useQuery(trpc.getSong.queryOptions({ ID: songId }));
  // the song's stems, when it was split (tools/stems); null otherwise
  const stems = useQuery(trpc.songStems.queryOptions({ songId }, { staleTime: Infinity }));
  const withStems = !!stems.data;
  const key = keyOf(songId, withStems);
  const [structure, setStructure] = useState<SongStructure | null>(cache.get(key) ?? null);

  useEffect(() => {
    // wait for the stems answer, so a song isn't analysed (and cached) without them
    if (!song.data || !stems.isFetched) return;
    if (stems.data) stemsAvailable.add(songId);
    const { beatGrid, encoderDelayMs, Length } = song.data;
    const beatMs = beatGrid.beats.map((b) => b.offsetMs - encoderDelayMs);
    /** Show a structure: its energy tints the regions, the minimap draws it. */
    const show = (s: SongStructure | null) => {
      setStructure(s);
      useWavesurferStore
        .getState()
        .setSongEnergy(s ? { beatMs, energy: s.energy, structure: s } : null);
    };
    show(cache.get(key) ?? null);
    if (!ws || cache.has(key)) return;
    const compute = () => {
      // Several components use this hook: the first one to hear "ready" analyses the
      // song, the others take its result (returning without it left them at null).
      const cached = cache.get(key);
      if (cached) return show(cached);
      const audio = ws.getDecodedData();
      if (!audio) return;
      // the player may still hold the previous song's audio
      if (Length && Math.abs(audio.duration - Length) > MAX_LENGTH_DIFF_S) return;
      const result = analyseAudio(audio, song.data, withStems ? stems.data : null);
      cache.set(key, result);
      if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
      show(result);
    };
    compute();
    return ws.on("ready", compute);
  }, [ws, song.data, songId, stems.isFetched, stems.data, key, withStems]);

  return structure;
}
