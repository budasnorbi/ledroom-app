import { useQuery, useMutation } from "@tanstack/react-query";
import type { LibraryTrack } from "@backend/nest/features/set-builder/set-builder.schemas";
import type { XmlExportResult } from "@backend/nest/features/set-builder/set-xml-export.service";
import { XmlExportDialog } from "./XmlExportDialog";
import { LucideEyeOff } from "lucide-react";
import { FC, ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useSetBuilderStore } from "../../store/set-builder.store";
import { cn } from "../../utils/cn";
import { keepListKeys } from "../../utils/list-nav";
import { insertTrack } from "../../utils/set-order";
import { queryClient, trpc } from "../../utils/trpc";
import { EqualizerLoader, LoadError } from "../ui/loading";
import { EnergyCurve } from "./EnergyCurve";
import { LibraryPanel } from "./LibraryPanel";
import { PreviewPlayer } from "./PreviewPlayer";
import { RecommendPanel } from "./RecommendPanel";
import { SetPanel } from "./SetPanel";

const Card: FC<{ title: ReactNode; className?: string; children: ReactNode }> = ({
  title,
  className,
  children
}) => (
  <section
    className={cn(
      "flex flex-col min-h-0 border rounded-xl bg-card text-card-foreground overflow-hidden",
      className
    )}
  >
    <header className="px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground border-b">
      {title}
    </header>
    <div className="flex-1 min-h-0">{children}</div>
  </section>
);

/** The active set as edited here: its tracks, saved as they change. */
function useActiveSet() {
  const activeSetId = useSetBuilderStore((s) => s.activeSetId);
  const setPrefs = useSetBuilderStore((s) => s.set);
  const sets = useQuery(trpc.setsList.queryOptions(undefined, { refetchOnWindowFocus: false }));
  const current = useQuery(
    trpc.setsGet.queryOptions(
      { id: activeSetId ?? "" },
      { enabled: !!activeSetId, refetchOnWindowFocus: false }
    )
  );
  const [trackIds, setTrackIds] = useState<string[]>([]);
  const loadedFor = useRef<string | null>(null);

  // the remembered set was deleted (or none chosen yet): open the newest one
  useEffect(() => {
    if (!sets.data) return;
    if (!activeSetId || !sets.data.some((s) => s.id === activeSetId)) {
      setPrefs({ activeSetId: sets.data[0]?.id ?? null });
    }
  }, [sets.data, activeSetId]);

  // take the stored tracks once per set; afterwards the edits here are the truth
  useEffect(() => {
    if (!activeSetId) {
      loadedFor.current = null;
      setTrackIds([]);
      return;
    }
    if (current.data && current.data.id === activeSetId && loadedFor.current !== activeSetId) {
      loadedFor.current = activeSetId;
      setTrackIds(current.data.trackIds);
    }
  }, [activeSetId, current.data]);

  const onError = (e: { message: string }) => toast.error(`Saving the set failed: ${e.message}`);
  const saveTracks = useMutation(
    trpc.setsSaveTracks.mutationOptions({
      onSuccess: () => void queryClient.invalidateQueries(trpc.setsList.queryFilter()),
      onError
    })
  );
  const create = useMutation(trpc.setsCreate.mutationOptions({ onError }));
  const rename = useMutation(
    trpc.setsRename.mutationOptions({
      onSuccess: () => void queryClient.invalidateQueries(trpc.setsList.queryFilter()),
      onError
    })
  );
  const duplicate = useMutation(trpc.setsDuplicate.mutationOptions({ onError }));
  const remove = useMutation(
    trpc.setsDelete.mutationOptions({
      onSuccess: () => void queryClient.invalidateQueries(trpc.setsList.queryFilter()),
      onError
    })
  );

  const updateTracks = (id: string, next: string[]) => {
    setTrackIds(next);
    saveTracks.mutate({ id, trackIds: next });
  };

  return {
    sets: sets.data ?? [],
    activeSetId,
    trackIds,
    activate: (id: string | null) => setPrefs({ activeSetId: id }),
    async create(name: string, trackIds: string[] = []) {
      const set = await create.mutateAsync({ name });
      if (trackIds.length) await saveTracks.mutateAsync({ id: set.id, trackIds });
      loadedFor.current = set.id;
      setTrackIds(trackIds);
      setPrefs({ activeSetId: set.id });
      await queryClient.invalidateQueries(trpc.setsList.queryFilter());
      return set.id;
    },
    rename: (name: string) => activeSetId && rename.mutate({ id: activeSetId, name }),
    /** Copies the active set (tracks + energy target) and opens the copy. */
    async duplicate(name: string) {
      if (!activeSetId) return;
      // the copy is made from the stored set: let a pending track save land first
      await saveTracks.mutateAsync({ id: activeSetId, trackIds });
      const copy = await duplicate.mutateAsync({ id: activeSetId, name });
      // the list must know the copy first, or the "remembered set was deleted" effect switches away
      await queryClient.invalidateQueries(trpc.setsList.queryFilter());
      loadedFor.current = copy.id;
      setTrackIds(copy.trackIds);
      setPrefs({ activeSetId: copy.id });
      toast.success(`Duplicated as “${copy.name}”`);
    },
    remove: () => {
      if (!activeSetId) return;
      remove.mutate({ id: activeSetId });
      setPrefs({ activeSetId: null });
    },
    setTracks: (next: string[]) => activeSetId && updateTracks(activeSetId, next)
  };
}

/**
 * Set builder: build a DJ set from the rekordbox collection with recommendations
 * for what comes next (BPM / key / energy, scenarios; can be turned off), pre-listen
 * from the hot cues, see the energy flow and drag the result into rekordbox.
 */
export const SetBuilderPage: FC = () => {
  const library = useQuery(
    trpc.setsLibrary.queryOptions(undefined, {
      staleTime: Infinity,
      refetchOnWindowFocus: false
    })
  );
  const refresh = useMutation(
    trpc.setsRefreshLibrary.mutationOptions({
      onSuccess: (data) => {
        queryClient.setQueryData(trpc.setsLibrary.queryKey(undefined), data);
        void queryClient.invalidateQueries(trpc.setsRecommend.queryFilter());
        toast.success(`Library re-read: ${data.length} tracks`);
      },
      onError: (e) => toast.error(e.message)
    })
  );
  const set = useActiveSet();
  const [exported, setExported] = useState<XmlExportResult | null>(null);
  const exportXml = useMutation(
    trpc.setsExportRekordboxXml.mutationOptions({
      onSuccess: setExported,
      onError: (e) => toast.error(`The rekordbox XML could not be written: ${e.message}`)
    })
  );
  // ↑ / ↓ keep stepping through the last track list after a click on a cue button etc.
  useEffect(() => keepListKeys(), []);
  const previewId = useSetBuilderStore((s) => s.previewId);
  const setPreview = useSetBuilderStore((s) => s.setPreview);
  const previewPlaying = useSetBuilderStore((s) => s.previewPlaying);
  const anchorId = useSetBuilderStore((s) => s.anchorId);
  const setAnchor = useSetBuilderStore((s) => s.setAnchor);
  const showRecommendations = useSetBuilderStore((s) => s.showRecommendations);
  const setPrefs = useSetBuilderStore((s) => s.set);
  const hideRecommendations = () => {
    setPrefs({ showRecommendations: false });
    toast("Recommendations hidden", {
      description: "Turn them back on in Settings › Set Builder.",
      action: { label: "Undo", onClick: () => setPrefs({ showRecommendations: true }) }
    });
  };
  /** A set track picked: it is played and becomes the insert point. */
  const pickInSet = (id: string) => {
    setAnchor(id);
    setPreview(id);
  };

  const byId = useMemo(
    () => new Map((library.data ?? []).map((t) => [t.id, t] as const)),
    [library.data]
  );
  const tracks = useMemo(
    () => set.trackIds.map((id) => byId.get(id)).filter((t): t is LibraryTrack => !!t),
    [set.trackIds, byId]
  );
  const inSet = useMemo(() => new Set(set.trackIds), [set.trackIds]);
  // Recommendations follow the picked set track (else the last one); added tracks go
  // in right after it, so a track can be put between two others.
  const anchorIndex = anchorId ? tracks.findIndex((t) => t.id === anchorId) : -1;
  const picked = anchorIndex >= 0;
  const fromIndex = picked ? anchorIndex : tracks.length - 1;
  const from = tracks[fromIndex] ?? null;
  const following = tracks[fromIndex + 1] ?? null;

  // the track in the player, and the set track after it (or after where it would go
  // in): its NEXT marker shows where that one comes in
  const previewTrack = previewId ? (byId.get(previewId) ?? null) : null;
  const previewIndex = previewTrack ? tracks.findIndex((t) => t.id === previewTrack.id) : -1;
  const afterIndex = previewIndex >= 0 ? previewIndex + 1 : following ? fromIndex + 1 : -1;

  const add = async (id: string) => {
    if (inSet.has(id)) {
      toast.info("Already in the set");
      return;
    }
    if (!set.activeSetId) {
      await set.create(`Set ${new Date().toLocaleDateString()}`, [id]);
      return;
    }
    set.setTracks(insertTrack(set.trackIds, picked ? anchorId : null, id));
    // the added track is the new insert point: the next one goes after it
    if (picked) setAnchor(id);
  };

  if (library.isLoading) {
    return (
      <div className="flex flex-col flex-1 items-center justify-center gap-3 text-sm text-muted-foreground">
        <EqualizerLoader />
        Reading the rekordbox collection…
      </div>
    );
  }
  if (library.error) {
    return (
      <div className="flex-1 grid place-items-center">
        <LoadError
          title="The library could not be read"
          detail={library.error.message}
          onRetry={() => void library.refetch()}
        />
      </div>
    );
  }

  return (
    <main className="flex flex-col flex-1 min-h-0 gap-3 p-3">
      <div
        className={cn(
          "grid flex-1 min-h-0 gap-3",
          showRecommendations
            ? "grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)_minmax(0,1fr)]"
            : "grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]"
        )}
      >
        <Card title="Set">
          <SetPanel
            sets={set.sets}
            activeSetId={set.activeSetId}
            onActivate={(id) => {
              setAnchor(null);
              set.activate(id);
            }}
            onCreate={(name) => void set.create(name)}
            onRename={(name) => set.rename(name)}
            onDuplicate={(name) => {
              setAnchor(null);
              set.duplicate(name).catch(() => undefined); // the mutation's onError toasts
            }}
            onDelete={set.remove}
            tracks={tracks}
            previewId={previewId}
            onPreview={pickInSet}
            insertAfterId={following ? (from?.id ?? null) : null}
            onMove={(from, to) => {
              const next = [...set.trackIds];
              const [moved] = next.splice(from, 1);
              next.splice(to, 0, moved);
              set.setTracks(next);
            }}
            onRemove={(i) => set.setTracks(set.trackIds.filter((_, j) => j !== i))}
            onExportXml={() => exportXml.mutate()}
            exporting={exportXml.isPending}
          />
          <XmlExportDialog result={exported} onClose={() => setExported(null)} />
        </Card>
        {/* off: not mounted, so no recommendations are computed either */}
        {showRecommendations && (
          <Card
            title={
              <span className="flex items-center gap-2">
                <span className="flex-1 truncate">
                  {following ? `Insert after #${fromIndex + 1}` : "Next track"}
                </span>
                <button
                  type="button"
                  onClick={hideRecommendations}
                  aria-label="Hide recommendations"
                  title="Hide recommendations (back on in Settings)"
                  className="-my-1 rounded p-0.5 hover:bg-accent hover:text-foreground"
                >
                  <LucideEyeOff className="size-3.5" />
                </button>
              </span>
            }
          >
            <RecommendPanel
              last={from}
              next={following}
              excludeIds={set.trackIds}
              previewId={previewId}
              onPreview={setPreview}
              onAdd={(id) => void add(id)}
            />
          </Card>
        )}
        <Card title={`Library (${library.data?.length ?? 0})`}>
          <LibraryPanel
            library={library.data ?? []}
            last={from}
            lastLabel={picked ? "Selected track" : "Last track"}
            inSet={inSet}
            previewId={previewId}
            refreshing={refresh.isPending}
            onRefresh={() => refresh.mutate()}
            onPreview={setPreview}
            onAdd={(id) => void add(id)}
          />
        </Card>
      </div>

      <div className="grid shrink-0 gap-3 grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card title="Pre-listen · keys 1-8 = hot cues A-H · Space = play">
          <div className="flex flex-col gap-2 p-3">
            <PreviewPlayer track={previewTrack} next={tracks[afterIndex] ?? null} />
          </div>
        </Card>
        <Card
          title={
            <span className="flex gap-3">
              <span>Energy flow</span>
              <span className="normal-case font-normal">
                <span className="text-primary">━ energy</span> · ─ BPM ·{" "}
                <span className="text-primary">◌ in the player</span>
              </span>
            </span>
          }
        >
          <div className="px-2 pt-1">
            <EnergyCurve
              tracks={tracks}
              onSelect={(i) => pickInSet(tracks[i].id)}
              preview={previewTrack}
              insertAt={fromIndex + 1}
              playing={previewPlaying}
            />
          </div>
        </Card>
      </div>
    </main>
  );
};
