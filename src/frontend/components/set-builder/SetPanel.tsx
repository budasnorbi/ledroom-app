import type {
  DjSetSummary,
  LibraryTrack
} from "@backend/nest/features/set-builder/set-builder.schemas";
import {
  LucideCopy,
  LucideFileOutput,
  LucideFolderInput,
  LucidePencil,
  LucidePlus,
  LucideTrash2,
  LucideX
} from "lucide-react";
import { FC, useState } from "react";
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
import { DragOut, fmtLength, TrackLine } from "./TrackBits";

const DRAG_TYPE = "application/x-ledroom-set-index";

/**
 * The set being built: pick / create / rename / delete sets, its tracks in play
 * order (drag a row to reorder, × to remove), each and all of them draggable out
 * to a rekordbox playlist.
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
  /** The track new tracks go in after, when that is not the end of the set (marked). */
  insertAfterId?: string | null;
  onMove: (from: number, to: number) => void;
  onRemove: (index: number) => void;
  /** Writes the sets as a rekordbox XML, with NEXT memory cues. */
  onExportXml?: () => void;
  exporting?: boolean;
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
  insertAfterId = null,
  onMove,
  onRemove,
  onExportXml,
  exporting = false
}) => {
  const [naming, setNaming] = useState<"new" | "rename" | "duplicate" | null>(null);
  const [name, setName] = useState("");
  const [dropAt, setDropAt] = useState<number | null>(null);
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
        <span className="tabular-nums">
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
        {onExportXml && (
          <button
            type="button"
            onClick={onExportXml}
            disabled={!tracks.length || exporting}
            title="Write the sets as a rekordbox XML: each track gets a memory cue “NEXT” where the next one comes in"
            className="flex items-center gap-1 px-2 py-1 rounded-md border text-foreground disabled:opacity-40"
          >
            <LucideFileOutput className="size-3.5" /> {exporting ? "Exporting…" : "XML + cues"}
          </button>
        )}
        <DragOut
          paths={tracks.map((t) => t.filePath)}
          title="Drag the whole set onto a rekordbox playlist"
          className={cn(
            "px-2 py-1 rounded-md border text-foreground",
            !tracks.length && "pointer-events-none opacity-40"
          )}
        >
          <LucideFolderInput className="size-3.5" /> Drag set to rekordbox
        </DragOut>
      </div>

      <div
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
          onSelect: onPreview,
          scrollTo: (i) =>
            document
              .getElementById(rowId("set", tracks[i].id))
              ?.scrollIntoView({ block: "nearest" })
        })}
        className="flex-1 min-h-0 overflow-y-auto p-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
      >
        {!activeSetId ? (
          <p className="p-4 text-sm text-muted-foreground">Create a set with + to start.</p>
        ) : !tracks.length ? (
          <p className="p-4 text-sm text-muted-foreground">
            Add a first track from the library (double-click or +). Recommendations follow the track
            picked here (else the last one), and new tracks go in right after it.
          </p>
        ) : (
          tracks.map((t, i) => (
            <div
              key={`${t.id}-${i}`}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData(DRAG_TYPE, String(i));
                e.dataTransfer.effectAllowed = "move";
              }}
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
                e.preventDefault();
                const rect = e.currentTarget.getBoundingClientRect();
                setDropAt(e.clientY < rect.top + rect.height / 2 ? i : i + 1);
              }}
              onDragLeave={() => setDropAt(null)}
              onDrop={(e) => {
                const from = Number(e.dataTransfer.getData(DRAG_TYPE));
                if (dropAt !== null && Number.isInteger(from)) {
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
                onSelect={() => onPreview(t.id)}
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
              {insertAfterId === t.id && (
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
