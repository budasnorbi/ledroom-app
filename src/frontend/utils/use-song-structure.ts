import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { beatFeatures, detectStructure, SongStructure } from "./song-structure";
import { trpc } from "./trpc";

/**
 * Structures of recently opened songs (the analysis takes a moment), with the beat grid
 * they are for: a grid corrected in rekordbox needs a new one.
 */
const cache = new Map<string, { grid: string; structure: SongStructure }>();
const CACHE_SIZE = 16;
/** Decoded audio this much longer or shorter (s) than rekordbox's length is another song. */
const MAX_LENGTH_DIFF_S = 2;

/** A song's structure as analysed, if it was analysed already. */
export const cachedSongStructure = (songId: string): SongStructure | null =>
  cache.get(songId)?.structure ?? null;

/** A song's structure from its decoded audio and beat grid. */
export function analyseAudio(
  audio: AudioBuffer,
  song: {
    beatGrid: { beats: { offsetMs: number; beatWithinBar: number }[] };
    encoderDelayMs: number;
  }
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
  return detectStructure(features, firstBar);
}

/**
 * The loaded song's structure (calm / build / drop per beat), computed from the
 * waveform's decoded audio once it is ready; null until then.
 */
export function useSongStructure(songId: string): SongStructure | null {
  const ws = useWavesurferStore((s) => s.ws);
  // the player reads it anew when the song is opened
  const song = useQuery(trpc.getSong.queryOptions({ ID: songId }, { staleTime: Infinity }));
  const key = songId;
  const [structure, setStructure] = useState<SongStructure | null>(cachedSongStructure(key));

  useEffect(() => {
    if (!song.data) return;
    const { beatGrid, encoderDelayMs, Length } = song.data;
    const beatMs = beatGrid.beats.map((b) => b.offsetMs - encoderDelayMs);
    const grid = beatGrid.beats.map((b) => `${b.offsetMs}/${b.beatWithinBar}`).join();
    const known = () => {
      const entry = cache.get(key);
      return entry?.grid === grid ? entry.structure : null;
    };
    /** Show a structure: its energy tints the regions, the minimap draws it. */
    const show = (s: SongStructure | null) => {
      setStructure(s);
      useWavesurferStore
        .getState()
        .setSongEnergy(s ? { beatMs, energy: s.energy, structure: s } : null);
    };
    show(known());
    if (!ws || known()) return;
    const compute = () => {
      // Several components use this hook: the first one to hear "ready" analyses the
      // song, the others take its result (returning without it left them at null).
      const cached = known();
      if (cached) return show(cached);
      const audio = ws.getDecodedData();
      if (!audio) return;
      // the player may still hold the previous song's audio
      if (Length && Math.abs(audio.duration - Length) > MAX_LENGTH_DIFF_S) return;
      const result = analyseAudio(audio, song.data);
      cache.set(key, { grid, structure: result });
      if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
      show(result);
    };
    compute();
    return ws.on("ready", compute);
  }, [ws, song.data, key]);

  return structure;
}
