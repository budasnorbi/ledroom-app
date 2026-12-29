import type { Region, SongSettings } from "@backend/nest/features/led/led.types";
import { queryClient, trpc } from "@render/utils/trpc";
import { useQuery } from "@tanstack/react-query";
import { useWavesurferStore } from "../store/wavesurfer.store";

type Generated = { why: Record<string, string> } | null | undefined;

/** WLED's plain color, the only effect in an arrangement. */
export const isPlain = (region: Region) => region.effect.fx === 0;

/**
 * The show is still the generator's plain-color arrangement and the DJ is checking where its
 * regions start and end: no effects until they say it is right.
 */
function inReview(regions: Region[], generated: Generated, settings: SongSettings | undefined) {
  return (
    !!settings &&
    !settings.arrangementOk &&
    settings.review !== "approved" &&
    // make_show.py starts the reasons of an arrangement's regions with this
    Object.values(generated?.why ?? {}).some((why) => why.startsWith("arrangement only")) &&
    regions.length > 0 &&
    regions.every(isPlain)
  );
}

export function useArrangementReview(songId: string | null): boolean {
  const input = { songId: songId ?? "" };
  const enabled = !!songId;
  const generated = useQuery(trpc.generatedShow.queryOptions(input, { enabled })).data;
  const settings = useQuery(trpc.songSettings.queryOptions(input, { enabled })).data;
  return useWavesurferStore((s) => inReview(Object.values(s.ledRegions), generated, settings));
}

/** The same outside React, from what the hook has loaded. */
export const isArrangementReview = (songId: string): boolean =>
  inReview(
    Object.values(useWavesurferStore.getState().ledRegions),
    queryClient.getQueryData(trpc.generatedShow.queryKey({ songId })),
    queryClient.getQueryData(trpc.songSettings.queryKey({ songId }))
  );
