import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useBatchStore } from "../store/batch.store";
import { useDjStore } from "../store/dj.store";
import { autoPrepQueue, runBatch } from "./show-batch";
import { queryClient, trpc } from "./trpc";

/** Deck songs a show was made for (or tried) in this session. */
const tried = new Set<string>();

/**
 * DJ mode: a song loaded on a deck without a show gets one made in the
 * background, by the rules (about a second), like a batch run does; it then
 * waits for review. Until it is there the deck plays the generic look.
 */
export function useAutoPrep(): void {
  const enabled = useDjStore((s) => s.enabled);
  // a string, so the effect runs when a deck loads another song, not on every push
  const deckSongs = useDjStore((s) => s.decks?.decks.map((d) => d?.songId ?? "").join("|") ?? "");
  const counts = useQuery(trpc.ledRegionCounts.queryOptions(undefined, { enabled }));
  const devices = useQuery(trpc.wledListDevices.queryOptions(undefined, { enabled }));
  const deviceId = devices.data?.[0]?.id ?? "";
  const catalog = useQuery(
    trpc.wledGetCatalog.queryOptions(
      { deviceId },
      { enabled: enabled && !!deviceId, staleTime: Infinity }
    )
  );
  const running = useRef(false);

  useEffect(() => {
    if (!enabled || !counts.data || !catalog.data || running.current) return;
    // a batch run makes shows already; its songs would be made twice
    if (useBatchStore.getState().running) return;
    const queue = autoPrepQueue(deckSongs.split("|"), counts.data, tried);
    if (!queue.length) return;
    queue.forEach((id) => tried.add(id));
    running.current = true;
    void runBatch({
      songIds: queue,
      deviceId,
      catalog: catalog.data,
      useStems: false,
      useAi: false,
      signal: new AbortController().signal,
      onProgress: () => void queryClient.invalidateQueries(trpc.ledRegionCounts.queryFilter())
    }).finally(() => {
      running.current = false;
      void queryClient.invalidateQueries(trpc.ledRegionCounts.queryFilter());
      void queryClient.invalidateQueries(trpc.listSongSettings.queryFilter());
    });
  }, [enabled, deckSongs, counts.data, catalog.data, deviceId]);
}
