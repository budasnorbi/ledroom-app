import { useQuery } from "@tanstack/react-query";
import type { Rgb } from "@backend/nest/features/led/led.types";
import { trpc } from "@render/utils/trpc";
import { useEffect, useState } from "react";
import { coverColors } from "./cover-colors";
import { songPair } from "./show-generator";

/**
 * The song's two colors (main first), as Generate picks them: the song's own
 * palette, else the cover's colors, else the rules' colors for the song. Null
 * until they are known.
 */
export function useSongColors(songId: string): [Rgb, Rgb] | null {
  const song = useQuery(trpc.getSong.queryOptions({ ID: songId }));
  const settings = useQuery(trpc.songSettings.queryOptions({ songId }));
  const analysis = useQuery(
    trpc.songAnalysis.queryOptions(
      { title: song.data?.Title ?? "", lengthS: song.data?.Length ?? 0 },
      { enabled: !!song.data?.Title, staleTime: Infinity }
    )
  );
  const imagePath = useQuery(trpc.getSongsList.queryOptions()).data?.find(
    (s) => s.ID === songId
  )?.ImagePath;
  const [colors, setColors] = useState<[Rgb, Rgb] | null>(null);

  const palette = settings.data?.palette;
  useEffect(() => {
    if (settings.isPending) return;
    let current = true;
    coverColors(imagePath)
      .catch(() => null)
      .then((cover) => {
        if (current) setColors(songPair(songId, analysis.data ?? null, cover, palette));
      });
    return () => {
      current = false;
    };
  }, [songId, imagePath, analysis.data, palette, settings.isPending]);

  return colors;
}

/** The song's main color (see useSongColors()). Null until it is known. */
export function useSongMainColor(songId: string): Rgb | null {
  return useSongColors(songId)?.[0] ?? null;
}
