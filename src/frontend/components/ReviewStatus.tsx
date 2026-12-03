import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, trpc, trpcClient } from "@render/utils/trpc";
import { FC, useEffect, useRef, useState } from "react";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { saveShowExample } from "../utils/ai-refine";
import { regionKind } from "../utils/learned-taste";
import { onUserEdit } from "../utils/region-history";
import { REVIEW_LABELS, reviewState } from "../utils/show-batch";
import { cachedSongStructure } from "../utils/use-song-structure";
import { NativeSelect } from "./ui/native-select";

type Review = "approved" | "redo" | "edited";

/**
 * The open song's review: approve its show (batch runs leave it alone), mark it
 * for redo with a note (the next batch run generates it again), or mark it as
 * edited by hand. A show waiting for review (or for redo) that the user edits
 * becomes "edited" by itself. Approving a show counts its effects as kept
 * (what the app learns from, see learned-taste.ts), once per show, and keeps it
 * as an example for the AI refine pass.
 */
export const ReviewStatus: FC<{ songId: string }> = ({ songId }) => {
  const settings = useQuery(trpc.songSettings.queryOptions({ songId }));
  const update = useMutation(trpc.updateSongSettings.mutationOptions());
  const regions = useWavesurferStore((s) => Object.keys(s.ledRegions).length);
  const [note, setNote] = useState("");
  useEffect(() => setNote(settings.data?.note ?? ""), [settings.data?.note, songId]);

  const save = (change: { review?: Review | null; note?: string; counted?: boolean }) => {
    const next = { songId, ...change };
    queryClient.setQueryData(trpc.songSettings.queryKey({ songId }), (old) => ({
      ...old,
      ...next
    }));
    update.mutate(next, {
      onSuccess: () => {
        void queryClient.invalidateQueries(trpc.listSongSettings.queryFilter());
      }
    });
  };

  // the user's edits make a generated show "edited"
  const latest = useRef({ settings: settings.data, save });
  latest.current = { settings: settings.data, save };
  useEffect(
    () =>
      onUserEdit(() => {
        const { settings: now, save: saveNow } = latest.current;
        const hasRegions = Object.keys(useWavesurferStore.getState().ledRegions).length > 0;
        if (now && hasRegions && (!now.review || now.review === "redo"))
          saveNow({ review: "edited" });
      }),
    [songId]
  );

  if (!settings.data) return null;
  const state = reviewState(regions, settings.data);

  return (
    <span className="flex items-center gap-1.5" title="Review of this song's show">
      <NativeSelect
        className="w-32"
        aria-label="Review"
        value={settings.data.review ?? ""}
        onChange={(e) => {
          const review = (e.target.value || null) as Review | null;
          // an approved show teaches the AI refine pass (ai-refine.ts)
          if (review === "approved") void saveShowExample(songId).catch(() => undefined);
          if (review === "approved" && !settings.data.counted) {
            countKept(songId);
            save({ review, counted: true });
          } else save({ review });
        }}
      >
        <option value="">{REVIEW_LABELS[state === "none" ? "none" : "todo"]}</option>
        <option value="approved">{REVIEW_LABELS.approved}</option>
        <option value="redo">{REVIEW_LABELS.redo}</option>
        <option value="edited">{REVIEW_LABELS.edited}</option>
      </NativeSelect>
      {settings.data.review === "redo" && (
        <input
          className="h-8 px-2 text-sm border rounded-lg w-44 border-input bg-background"
          placeholder="What should change?"
          aria-label="Redo note"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onBlur={() => note !== (settings.data.note ?? "") && save({ note })}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        />
      )}
    </span>
  );
};

/** Counts the open show's effects as kept, per section kind (for learned-taste.ts). */
function countKept(songId: string) {
  const { ledRegions, songEnergy } = useWavesurferStore.getState();
  const structure = cachedSongStructure(songId);
  if (!structure || !songEnergy) return;
  const regions = Object.values(ledRegions);
  void Promise.all(
    [...new Set(regions.map((r) => r.deviceId))].map((deviceId) =>
      queryClient
        .fetchQuery(trpc.wledGetCatalog.queryOptions({ deviceId }, { staleTime: Infinity }))
        .then((c) => [deviceId, c] as const)
    )
  )
    .then((catalogs) => {
      const effects = new Map(catalogs.map(([id, c]) => [id, c.effects]));
      const edits = regions.flatMap((r) => {
        const kind = regionKind(r, structure, songEnergy.beatMs);
        const effect = effects.get(r.deviceId)?.[r.effect.fx];
        return kind && effect ? [{ kind, as: "kept" as const, effect }] : [];
      });
      return edits.length ? trpcClient.recordEdits.mutate(edits) : undefined;
    })
    .then(() => queryClient.invalidateQueries(trpc.editStats.queryFilter()))
    .catch(() => undefined);
}
