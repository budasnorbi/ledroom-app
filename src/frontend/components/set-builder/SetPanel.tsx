import type {
  DjSetSummary,
  LibraryTrack
} from "@backend/nest/features/set-builder/set-builder.schemas";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  LucideCheck,
  LucideCopy,
  LucidePencil,
  LucideRefreshCw,
  LucideTriangleAlert,
  LucidePlus,
  LucideTrash2,
  LucideX
} from "lucide-react";
import { FC, ReactNode, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useSetBuilderStore } from "../../store/set-builder.store";
import { trpc } from "../../utils/trpc";
import { cn } from "../../utils/cn";
import { rowId, TRACK_LIST_ATTR, trackListKeys } from "../../utils/list-nav";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger
} from "../ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { fmtLength, TrackLine } from "./TrackBits";
import { PluginSlot } from "../../plugins";

const DRAG_TYPE = "application/x-ledroom-set-index";

/**
 * The set being built: pick / create / rename / delete sets, its tracks in play
 * order (drag a row to reorder, × to remove, each draggable out as a file), and
 * the state of their rekordbox playlist sync.
 */
export const SetPanel: FC<{
  sets: DjSetSummary[];
  activeSetId: string | null;
  onActivate: (id: string | null) => void;
  onCreate: (name: string) => void;
  onRename: (name: string) => void;
  /** Copies the active set under the given name and opens the copy. */
  onDuplicate: (name: string) => void;
  onDelete: () => void;
  tracks: LibraryTrack[];
  previewId: string | null;
  /** Picks a set track: it plays and new tracks go in after it. */
  onPreview: (id: string) => void;
  /** The row picked last (a track can be in the set twice), and one being picked. */
  pickedRow?: number;
  onPickRow?: (row: number) => void;
  /** The row new tracks go in after, when that is not the end of the set (marked). */
  insertAfterRow?: number | null;
  onMove: (from: number, to: number) => void;
  onRemove: (index: number) => void;
}> = ({
  sets,
  activeSetId,
  onActivate,
  onCreate,
  onRename,
  onDuplicate,
  onDelete,
  tracks,
  previewId,
  onPreview,
  pickedRow = -1,
  onPickRow,
  insertAfterRow = null,
  onMove,
  onRemove
}) => {
  const [naming, setNaming] = useState<"new" | "rename" | "duplicate" | null>(null);
  const [name, setName] = useState("");
  const [dropAt, setDropAt] = useState<number | null>(null);
  /** The track being dragged: its row can change meanwhile (the set edited in rekordbox). */
  const dragged = useRef<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const scrollToRow = (row: number) =>
    listRef.current?.children[row]?.scrollIntoView({ block: "nearest" });
  // a track picked elsewhere (energy flow, library) or before this page was left: its row is shown
  const previewRequest = useSetBuilderStore((s) => s.previewRequest);
  const filled = tracks.length > 0;
  useEffect(() => {
    scrollToRow(
      tracks[pickedRow]?.id === previewId ? pickedRow : tracks.findIndex((t) => t.id === previewId)
    );
  }, [previewRequest, filled]);
  // a track just added: its row is shown
  const listed = useRef({ activeSetId, tracks });
  useEffect(() => {
    const before = listed.current;
    listed.current = { activeSetId, tracks };
    if (before.activeSetId !== activeSetId || !before.tracks.length) return;
    if (tracks.length !== before.tracks.length + 1) return;
    scrollToRow(tracks.findIndex((t, i) => t.id !== before.tracks[i]?.id));
  }, [activeSetId, tracks]);
  const pick = (id: string, row: number) => {
    onPickRow?.(row);
    onPreview(id);
  };
  const active = sets.find((s) => s.id === activeSetId) ?? null;
  const totalS = tracks.reduce((sum, t) => sum + (t.lengthS ?? 0), 0);
  // what plays on its own: hot cue B to the last hot cue (intros / outros overlap)
  const mixedS = tracks.reduce(
    (sum, t) => sum + (t.mix ? t.mix.mixOutS - t.mix.mixInS : (t.lengthS ?? 0)),
    0
  );

  const submitName = () => {
    const n = name.trim();
    if (n) (({ new: onCreate, rename: onRename, duplicate: onDuplicate }) as const)[naming!](n);
    setNaming(null);
  };

  return (
    <div className="flex flex-col min-h-0 h-full">
      <div className="flex items-center gap-1.5 p-2 border-b">
        {naming ? (
          <>
            <Input
              autoFocus
              value={name}
              placeholder="Set name"
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") submitName();
                if (e.key === "Escape") setNaming(null);
              }}
              className="h-7"
            />
            <Button size="sm" onClick={submitName}>
              Save
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              onClick={() => setNaming(null)}
              aria-label="Cancel"
            >
              <LucideX />
            </Button>
          </>
        ) : (
          <>
            <Select
              value={activeSetId ?? undefined}
              onValueChange={(id) => onActivate(id)}
              disabled={!sets.length}
            >
              <SelectTrigger size="sm" aria-label="Set" className="flex-1 min-w-0">
                <SelectValue placeholder="No sets yet" />
              </SelectTrigger>
              <SelectContent>
                {sets.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name} ({s.trackCount})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              size="icon-sm"
              variant="ghost"
              title="New set"
              aria-label="New set"
              onClick={() => {
                setName("");
                setNaming("new");
              }}
            >
              <LucidePlus />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              title="Rename set"
              aria-label="Rename set"
              disabled={!active}
              onClick={() => {
                setName(active?.name ?? "");
                setNaming("rename");
              }}
            >
              <LucidePencil />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              title="Duplicate set"
              aria-label="Duplicate set"
              disabled={!active}
              onClick={() => {
                setName(active ? `${active.name} (copy)`.slice(0, 100) : "");
                setNaming("duplicate");
              }}
            >
              <LucideCopy />
            </Button>
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  title="Delete set"
                  aria-label="Delete set"
                  disabled={!active}
                >
                  <LucideTrash2 />
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Delete the set “{active?.name}”?</AlertDialogTitle>
                  <AlertDialogDescription>
                    {active?.trackCount === 1 ? "Its track stays" : "Its tracks stay"} in rekordbox;
                    only this set and its energy target are removed.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Keep it</AlertDialogCancel>
                  <AlertDialogAction variant="destructive" onClick={onDelete}>
                    Delete set
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </>
        )}
      </div>

      <div className="flex items-center gap-2 px-3 py-1.5 text-xs text-muted-foreground border-b">
        {/* one line: the sync label changes length, a wrap would shift the rows mid-drag */}
        <span
          className="tabular-nums min-w-0 truncate"
          title={`${tracks.length} tracks · ${fmtLength(totalS)}`}
        >
          {tracks.length} tracks · {fmtLength(totalS)}
          {tracks.length > 0 && (
            <>
              {" · "}
              <span
                className="text-foreground"
                title="Playing time when mixed: each track from hot cue B (end of the intro) to its last hot cue (start of the outro), the intros and outros overlapping the tracks around them"
              >
                mixed ≈ {fmtLength(mixedS)}
              </span>
            </>
          )}
        </span>
        <span className="flex-1" />
        <PluginSlot slot="set" props={{}} />
        <RekordboxSyncButton />
      </div>

      <div
        ref={listRef}
        role="listbox"
        aria-label="Set tracks"
        tabIndex={0}
        {...{ [TRACK_LIST_ATTR]: "" }}
        aria-activedescendant={
          previewId && tracks.some((t) => t.id === previewId) ? rowId("set", previewId) : undefined
        }
        onKeyDown={trackListKeys({
          ids: tracks.map((t) => t.id),
          selectedId: previewId,
          selectedIndex: tracks[pickedRow]?.id === previewId ? pickedRow : undefined,
          onSelect: onPreview,
          scrollTo: (i) => {
            onPickRow?.(i);
            scrollToRow(i);
          }
        })}
        className="flex-1 min-h-0 overflow-y-auto p-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
      >
        {!activeSetId ? (
          <p className="p-4 text-sm text-muted-foreground">Create a set with + to start.</p>
        ) : !tracks.length ? (
          <p className="p-4 text-sm text-muted-foreground">
            Add a first track from the library (double-click or +). New tracks go in right after the
            track picked here (else the last one).
          </p>
        ) : (
          tracks.map((t, i) => (
            <div
              key={`${t.id}-${i}`}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData(DRAG_TYPE, String(i));
                e.dataTransfer.effectAllowed = "move";
                dragged.current = t.id;
              }}
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
                e.preventDefault();
                const rect = e.currentTarget.getBoundingClientRect();
                setDropAt(e.clientY < rect.top + rect.height / 2 ? i : i + 1);
              }}
              onDragLeave={() => setDropAt(null)}
              onDrop={(e) => {
                let from = Number(e.dataTransfer.getData(DRAG_TYPE));
                if (tracks[from]?.id !== dragged.current)
                  from = tracks.findIndex((x) => x.id === dragged.current);
                if (dropAt !== null && from >= 0) {
                  onMove(from, dropAt > from ? dropAt - 1 : dropAt);
                }
                setDropAt(null);
              }}
              onDragEnd={() => setDropAt(null)}
              className={cn(
                "border-y-2 border-transparent",
                dropAt === i && "border-t-primary",
                dropAt === i + 1 && i === tracks.length - 1 && "border-b-primary"
              )}
            >
              <TrackLine
                id={rowId("set", t.id)}
                track={t}
                selected={previewId === t.id}
                onSelect={() => pick(t.id, i)}
                leading={
                  <span className="w-5 text-right text-xs tabular-nums text-muted-foreground">
                    {i + 1}
                  </span>
                }
                trailing={
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemove(i);
                    }}
                    className="opacity-0 group-hover:opacity-100 text-muted-foreground hover:text-destructive"
                    aria-label="Remove from set"
                    title="Remove from set"
                  >
                    <LucideX className="size-4" />
                  </button>
                }
              />
              {insertAfterRow === i && (
                <div
                  data-testid="insert-point"
                  className="flex items-center gap-1.5 px-2 text-[10px] leading-4 text-primary"
                >
                  <span className="flex-1 border-t-2 border-dashed border-primary/70" />
                  new tracks go in here
                  <span className="flex-1 border-t-2 border-dashed border-primary/70" />
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
};

const SYNC_LABEL = {
  synced: "Synced to rekordbox",
  pending: "Syncing soon…",
  waiting: "Waiting for rekordbox to close…",
  syncing: "Syncing…",
  error: "Sync failed, retry",
  asking: "Another library: choose"
} as const;

/** Whose tracks count in another rekordbox library; without a trigger it is open at once. */
const LibraryQuestion: FC<{ trigger?: ReactNode }> = ({ trigger }) => {
  const answer = useMutation(trpc.setsSyncAnswer.mutationOptions());
  return (
    <AlertDialog defaultOpen={!trigger}>
      {trigger && <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>}
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Which tracks count?</AlertDialogTitle>
          <AlertDialogDescription>
            You picked another rekordbox library, and its “LedRoom Sets” playlists differ from your
            sets. If it is an older copy, keep your sets: its playlists are then overwritten.
            Nothing is synced until you choose.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Not now</AlertDialogCancel>
          <AlertDialogAction onClick={() => answer.mutate({ wins: "library" })}>
            Take the playlists
          </AlertDialogAction>
          <AlertDialogAction onClick={() => answer.mutate({ wins: "sets" })}>
            Keep my sets
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

/** On every page: asks as soon as another library was picked (Settings). */
export const AskAboutLibrary: FC = () => {
  const status = useQuery(trpc.setsSyncStatus.queryOptions(undefined, { refetchInterval: 1000 }));
  return status.data?.state === "asking" ? <LibraryQuestion /> : null;
};

/**
 * The rekordbox playlist sync: its state, and a click to sync now (with a backup of
 * the library first). While rekordbox is open the sync waits for it to quit.
 */
const RekordboxSyncButton: FC = () => {
  const status = useQuery(trpc.setsSyncStatus.queryOptions(undefined, { refetchInterval: 1000 }));
  const syncNow = useMutation(trpc.setsSyncNow.mutationOptions());
  const state = status.data?.state ?? "pending";
  const busy = state === "waiting" || state === "syncing" || state === "pending";

  // a toast for each failure and each sync that left tracks out, not every poll
  const last = useRef(status.data);
  useEffect(() => {
    const prev = last.current;
    const now = status.data;
    last.current = now;
    if (!now || !prev || prev.state === now.state) return;
    if (now.state === "error") toast.error(`Syncing the sets to rekordbox failed: ${now.error}`);
    if (now.state === "synced" && now.skipped)
      toast.warning(
        `${now.skipped} set tracks are no longer in the rekordbox collection and were left out`
      );
  }, [status.data]);

  const button = (
    <button
      type="button"
      onClick={state === "asking" ? undefined : () => syncNow.mutate()}
      title={`The rekordbox folder “LedRoom Sets” mirrors these sets, one playlist each (tracks changed there come back into the set, names are overwritten). Click to back up the library and sync now.${status.data?.error ? `\n${status.data.error}` : ""}`}
      className={cn(
        "flex shrink-0 items-center gap-1 px-2 py-1 rounded-md border text-foreground whitespace-nowrap",
        state === "waiting" && "animate-pulse border-amber-500/60",
        state === "asking" && "border-amber-500/60",
        state === "error" && "border-destructive text-destructive"
      )}
    >
      {state === "synced" ? (
        <LucideCheck className="size-3.5" />
      ) : state === "error" || state === "asking" ? (
        <LucideTriangleAlert className="size-3.5" />
      ) : (
        <LucideRefreshCw className={cn("size-3.5", busy && "animate-spin")} />
      )}
      {SYNC_LABEL[state]}
    </button>
  );
  return state === "asking" ? <LibraryQuestion trigger={button} /> : button;
};
