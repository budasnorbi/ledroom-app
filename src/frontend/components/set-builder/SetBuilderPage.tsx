import { useQuery, useMutation } from "@tanstack/react-query";
import { FC, ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useSetBuilderStore } from "../../store/set-builder.store";
import { cn } from "../../utils/cn";
import { keepListKeys } from "../../utils/list-nav";
import { insertTrack, takenIds, visibleRows } from "../../utils/set-order";
import { queryClient, trpc } from "../../utils/trpc";
import { EqualizerLoader, LoadError } from "../ui/loading";
import { EnergyCurve } from "./EnergyCurve";
import { LibraryPanel } from "./LibraryPanel";
import { PreviewPlayer } from "./PreviewPlayer";
import { SetPanel } from "./SetPanel";

const Card: FC<{ title: ReactNode; className?: string; children: ReactNode }> = ({
  title,
  className,
  children
}) => (
  <section
    className={cn("flex flex-col min-h-0 bg-card text-card-foreground overflow-hidden", className)}
  >
    <header className="px-3 py-2 font-semibold border-b">{title}</header>
    <div className="flex-1 min-h-0">{children}</div>
  </section>
);

const NO_TRACKS: string[] = [];

/** Tracks edited but not saved yet, by set: a set opened again meanwhile is still read without them. */
const unsaved = new Map<string, string[]>();

/** The active set as edited here: its tracks, saved as they change. */
function useActiveSet() {
  const activeSetId = useSetBuilderStore((s) => s.activeSetId);
  const setPrefs = useSetBuilderStore((s) => s.set);
  const sets = useQuery(trpc.setsList.queryOptions(undefined, { refetchOnWindowFocus: false }));
  const current = useQuery(
    trpc.setsGet.queryOptions(
      { id: activeSetId ?? "" },
      // not kept once another set or tab is open: coming back takes the stored tracks
      { enabled: !!activeSetId, refetchOnWindowFocus: false, gcTime: 0 }
    )
  );
  const [trackIds, setTrackIds] = useState<string[]>([]);
  const loadedFor = useRef<string | null>(null);
  const setsVersion = useQuery(
    trpc.setsSyncStatus.queryOptions(undefined, {
      refetchInterval: 1000,
      select: (s) => s.setsVersion
    })
  ).data;
  // the remembered set was deleted (or none chosen yet): open the newest one
  useEffect(() => {
    if (!sets.data) return;
    if (!activeSetId || !sets.data.some((s) => s.id === activeSetId)) {
      setPrefs({ activeSetId: sets.data[0]?.id ?? null });
    }
  }, [sets.data, activeSetId]);

  /** The active set's tracks as stored (null: not read yet). */
  const stored =
    activeSetId && current.data?.id === activeSetId
      ? (unsaved.get(activeSetId) ?? current.data.trackIds)
      : null;

  // take the stored tracks once per set; afterwards the edits here are the truth
  useEffect(() => {
    if (!activeSetId) {
      loadedFor.current = null;
      setTrackIds([]);
      return;
    }
    // not while they are read again: the old ones would hide the edit made in rekordbox
    if (current.isFetching || !stored) return;
    if (loadedFor.current !== activeSetId) {
      loadedFor.current = activeSetId;
      setTrackIds(stored);
    }
  }, [activeSetId, current.data, current.isFetching]);

  // the start-up sync imported sets from rekordbox or dropped tracks gone from it: reload
  // (after the effect above, which in the same render still has the old tracks)
  useEffect(() => {
    if (!setsVersion) return;
    loadedFor.current = null;
    void queryClient.invalidateQueries(trpc.setsList.queryFilter());
    void queryClient.invalidateQueries(trpc.setsGet.queryFilter());
  }, [setsVersion]);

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

  // the open set's tracks; null while a set just picked still loads (never the last set's)
  const loaded = loadedFor.current === activeSetId ? trackIds : stored;

  /** Whether edits made in rekordbox came into the sets since they were read: a save here would undo them. */
  const outdated = async () => {
    const now = await queryClient
      .fetchQuery(trpc.setsSyncStatus.queryOptions())
      .catch(() => undefined);
    if (!now || setsVersion === undefined || now.setsVersion === setsVersion) return false;
    toast.info("The sets were just updated from rekordbox: please make that change again");
    return true;
  };

  /** False when the change was not taken. */
  const updateTracks = async (id: string, next: string[]): Promise<boolean> => {
    // also while it is read again after an edit in rekordbox
    if (!loaded || (loadedFor.current !== id && current.isFetching)) {
      toast.info("The set is still loading");
      return false;
    }
    loadedFor.current = id;
    setTrackIds(next);
    queryClient.setQueryData(trpc.setsGet.queryKey({ id }), (s) => s && { ...s, trackIds: next });
    unsaved.set(id, next);
    const done = () => void (unsaved.get(id) === next && unsaved.delete(id));
    if (await outdated()) {
      done();
      return false;
    }
    saveTracks.mutateAsync({ id, trackIds: next }).then(done, done);
    return true;
  };

  return {
    sets: sets.data ?? [],
    activeSetId,
    trackIds: loaded ?? NO_TRACKS,
    activate: (id: string | null) => setPrefs({ activeSetId: id }),
    /** `trackIds` may still grow while the set is made: what came in is saved too. */
    async create(name: string, trackIds: string[] = []) {
      const set = await create.mutateAsync({ name });
      let saved = 0;
      const save = async () => {
        while (saved < trackIds.length) {
          saved = trackIds.length;
          await saveTracks.mutateAsync({ id: set.id, trackIds: [...trackIds] });
        }
      };
      await save();
      // the list must know the set first, or the "remembered set was deleted" effect switches away
      await queryClient.invalidateQueries(trpc.setsList.queryFilter());
      await save();
      loadedFor.current = set.id;
      setTrackIds([...trackIds]);
      setPrefs({ activeSetId: set.id });
      return set.id;
    },
    rename: (name: string) => activeSetId && rename.mutate({ id: activeSetId, name }),
    /** Copies the active set (tracks + energy target) and opens the copy. */
    async duplicate(name: string) {
      if (!activeSetId || !loaded || (await outdated())) return;
      // the copy is made from the stored set: let a pending track save land first
      await saveTracks.mutateAsync({ id: activeSetId, trackIds: loaded });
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
    setTracks: async (next: string[]) => !!activeSetId && updateTracks(activeSetId, next)
  };
}

/**
 * Set builder: build a DJ set from the rekordbox collection, pre-listen
 * from the hot cues and see the energy flow. Sets sync to rekordbox playlists on their own.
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
        void queryClient.invalidateQueries(trpc.getSongsList.queryFilter());
        void queryClient.invalidateQueries(trpc.getPlaylists.queryFilter());
        toast.success(`Library re-read: ${data.length} tracks`);
      },
      onError: (e) => toast.error(e.message)
    })
  );
  const set = useActiveSet();
  // ↑ / ↓ keep stepping through the last track list after a click on a cue button etc.
  useEffect(() => keepListKeys(), []);
  const previewId = useSetBuilderStore((s) => s.previewId);
  const setPreview = useSetBuilderStore((s) => s.setPreview);
  const previewPlaying = useSetBuilderStore((s) => s.previewPlaying);
  const anchorId = useSetBuilderStore((s) => s.anchorId);
  const setAnchor = useSetBuilderStore((s) => s.setAnchor);
  /** Which row of the set was picked: a track can be in it twice. */
  const [pickedRow, setPickedRow] = useState(-1);
  /** A set track picked: it is played and becomes the insert point. */
  const pickInSet = (id: string) => {
    setAnchor(id);
    setPreview(id);
  };

  const byId = useMemo(
    () => new Map((library.data ?? []).map((t) => [t.id, t] as const)),
    [library.data]
  );
  // a track imported in rekordbox meanwhile and put in the set there: read the library
  // again, once per track (one that is gone from rekordbox stays unknown)
  const lookedUp = useRef(new Set<string>());
  useEffect(() => {
    if (!library.data) return;
    const unknown = set.trackIds.filter((id) => !byId.has(id) && !lookedUp.current.has(id));
    if (!unknown.length) return;
    unknown.forEach((id) => lookedUp.current.add(id));
    refresh.mutate();
  }, [set.trackIds, byId]);
  const { rows: tracks, positions: rowPositions } = useMemo(
    () => visibleRows(set.trackIds, byId),
    [set.trackIds, byId]
  );
  const inSet = useMemo(
    () => takenIds(set.trackIds, library.data ?? []),
    [set.trackIds, library.data]
  );
  // Added tracks go in right after the picked set track (else the last one), so a track can be put between two others.
  const rowOf = (id: string) =>
    tracks[pickedRow]?.id === id ? pickedRow : tracks.findIndex((t) => t.id === id);
  const anchorIndex = anchorId ? rowOf(anchorId) : -1;
  const picked = anchorIndex >= 0;
  const fromIndex = picked ? anchorIndex : tracks.length - 1;
  const from = tracks[fromIndex] ?? null;
  const following = tracks[fromIndex + 1] ?? null;

  // the track in the player, and the set track after it (or after where it would go
  // in): its NEXT marker shows where that one comes in
  const previewTrack = previewId ? (byId.get(previewId) ?? null) : null;
  const previewIndex = previewTrack ? rowOf(previewTrack.id) : -1;
  const afterIndex = previewIndex >= 0 ? previewIndex + 1 : following ? fromIndex + 1 : -1;

  /** The tracks of a first set while it is being made. */
  const firstSet = useRef<string[] | null>(null);
  const add = async (id: string) => {
    if (inSet.has(id)) {
      toast.info("Already in the set");
      return;
    }
    if (!set.activeSetId) {
      if (firstSet.current) {
        if (!firstSet.current.includes(id)) firstSet.current.push(id);
        return;
      }
      firstSet.current = [id];
      try {
        await set.create(`Set ${new Date().toLocaleDateString()}`, firstSet.current);
      } finally {
        firstSet.current = null;
      }
      return;
    }
    const added = set.setTracks(
      insertTrack(set.trackIds, picked ? rowPositions[anchorIndex] : null, id)
    );
    if (!picked) return;
    // the added track is the new insert point: the next one goes after it
    setAnchor(id);
    // not taken: made again, it goes in at the same place
    if (!(await added) && useSetBuilderStore.getState().anchorId === id) setAnchor(anchorId);
  };
  /** The picked row after an edit: `order` holds the rows as they were, in their new order. */
  const keepPicked = (order: number[]) => setPickedRow((row) => order.indexOf(row));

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
    <main className="flex flex-col flex-1 min-h-0 gap-px bg-border">
      <div className="grid flex-1 min-h-0 gap-px grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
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
            pickedRow={pickedRow}
            onPickRow={setPickedRow}
            insertAfterRow={following ? fromIndex : null}
            onMove={(from, to) => {
              const next = [...set.trackIds];
              const [moved] = next.splice(rowPositions[from], 1);
              next.splice(rowPositions[to], 0, moved);
              void set.setTracks(next);
              const order = tracks.map((_, i) => i).filter((i) => i !== from);
              order.splice(to, 0, from);
              keepPicked(order);
            }}
            onRemove={(i) => {
              void set.setTracks(set.trackIds.filter((_, j) => j !== rowPositions[i]));
              keepPicked(tracks.map((_, j) => j).filter((j) => j !== i));
            }}
          />
        </Card>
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

      <div className="grid shrink-0 gap-px grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
        <Card
          title={
            <span className="flex gap-3">
              Pre-listen
              <span className="font-normal text-muted-foreground">
                1 to 8: hot cues A to H, Space: play
              </span>
            </span>
          }
        >
          <div className="flex flex-col gap-2 p-3">
            <PreviewPlayer track={previewTrack} next={tracks[afterIndex] ?? null} />
          </div>
        </Card>
        <Card
          title={
            <span className="flex gap-3">
              <span>Energy flow</span>
              <span className="font-normal text-muted-foreground">
                <span className="text-primary">━ energy</span> · ─ BPM ·{" "}
                <span className="text-primary">◌ in the player</span>
              </span>
            </span>
          }
        >
          <div className="px-2 pt-1">
            <EnergyCurve
              tracks={tracks}
              onSelect={(i) => {
                setPickedRow(i);
                pickInSet(tracks[i].id);
              }}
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
