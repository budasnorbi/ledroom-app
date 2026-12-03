import { useQuery, useMutation } from "@tanstack/react-query";
import { AUDIO_SIGNALS, type SongAudio } from "@backend/nest/features/led/audio-signals";
import { useEffect } from "react";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { mixBands } from "./mix-bands";
import { queryClient, trpc } from "./trpc";

/** Decoded audio this much longer or shorter (s) than rekordbox's length is another song. */
const MAX_LENGTH_DIFF_S = 2;

const decodeLane = (b64: string): Uint8Array => {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

/**
 * Keeps the loaded song's audio signals in the store (`songAudio`) for the
 * preview. A song whose mix bands were never computed gets them from the
 * waveform's decoded audio, saved for the strips (and DJ mode) to use.
 */
export function useSongAudio(songId: string): void {
  const ws = useWavesurferStore((s) => s.ws);
  const song = useQuery(trpc.getSong.queryOptions({ ID: songId }));
  const audio = useQuery(trpc.songAudio.queryOptions({ songId }, { staleTime: Infinity }));
  const { mutate: saveBands, isIdle } = useMutation(
    trpc.saveSongMixBands.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries(trpc.songAudio.queryFilter({ songId })),
      onError: (err) => console.error(err)
    })
  );

  useEffect(() => {
    if (!audio.data) return;
    const signals: SongAudio = {};
    for (const signal of AUDIO_SIGNALS) {
      const b64 = audio.data.lanes[signal];
      if (b64) signals[signal] = decodeLane(b64);
    }
    useWavesurferStore.getState().setSongAudio(signals);
    return () => useWavesurferStore.getState().setSongAudio(null);
  }, [audio.data]);

  // mix bands are kept for rekordbox songs (numeric ids), once each
  const needsMix = audio.data?.mix === false && /^\d+$/.test(songId) && isIdle;
  const length = song.data?.Length;
  useEffect(() => {
    if (!ws || !needsMix) return;
    const compute = () => {
      const decoded = ws.getDecodedData();
      if (!decoded) return;
      // the player may still hold the previous song's audio
      if (length && Math.abs(decoded.duration - length) > MAX_LENGTH_DIFF_S) return;
      const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) =>
        decoded.getChannelData(i)
      );
      saveBands({ songId, bands: mixBands(channels, decoded.sampleRate) });
    };
    compute();
    return ws.on("ready", compute);
  }, [ws, needsMix, length, songId, saveBands]);
}
