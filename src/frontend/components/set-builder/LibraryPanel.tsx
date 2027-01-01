import { keyName } from "@backend/nest/features/set-builder/camelot";
import type { LibraryTrack, Phase } from "@backend/nest/features/set-builder/set-builder.schemas";
import { LucideKeyRound, LucidePlus, LucideRefreshCw, LucideSearch } from "lucide-react";
import { FC, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useDebounce } from "use-debounce";
import { useSetBuilderStore } from "../../store/set-builder.store";
import { cn } from "../../utils/cn";
import { keyFeel } from "../../utils/key-feel";
import { rowId, TRACK_LIST_ATTR, trackListKeys } from "../../utils/list-nav";
import { sortTracks } from "../../utils/track-sort";
import { useVirtualRows } from "../../utils/use-virtual-rows";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Toggle } from "../ui/toggle";
import { ToggleGroup } from "../ui/toggle-group";
import { CamelotPicker, expandKeys } from "./CamelotPicker";
import { SortBar } from "./SortBar";
import { usePlugin } from "../../plugins/use-plugin";
import { phaseItems } from "./PhaseItems";
import { KeyBadge, TrackLine } from "./TrackBits";

/** Height of a library row (px, the `h-11` below): the list is virtualized on it. */
const ROW_HEIGHT = 44;

/** A row of the list: a track, or (sorted by key) the heading of a key's tracks. */
type Item =
  | { kind: "track"; track: LibraryTrack; n: number }
  | { kind: "group"; camelot: string | null; count: number };

/**
 * The heading of a key's tracks: its name, how many, and how it feels after the
 * track the set goes on from ("+2 energy boost: a clear lift…").
 */
const KeyGroupHeader: FC<{
  camelot: string | null;
  count: number;
  from: string | null;
  className?: string;
  style?: React.CSSProperties;
}> = ({ camelot, count, from, className, style }) => {
  const feel = keyFeel(camelot, from);
  return (
    <div
      role="presentation"
      data-testid="key-group"
      title={feel ?? undefined}
      style={style}
      className={cn("flex h-11 items-center gap-2 border-b bg-card px-2", className)}
    >
      <KeyBadge camelot={camelot} />
      <div className="flex min-w-0 flex-col leading-tight">
        <span className="text-xs font-semibold">
          {keyName(camelot) ?? "Unknown key"}{" "}
          <span className="font-normal text-muted-foreground">
            · {count} track{count === 1 ? "" : "s"}
          </span>
        </span>
        {feel && <span className="truncate text-[11px] text-muted-foreground">{feel}</span>}
      </div>
    </div>
  );
};

/** Lower-case words of a query; every one must be in a track's search text. */
const queryWords = (query: string) => query.toLowerCase().split(/\s+/).filter(Boolean);

/**
 * The whole collection: search by title / artist / genre, filter by phase
 * playlist and by key on the Camelot wheel, sort by key (the default: each key's
 * tracks under a heading that says how that key feels after the last track, kept
 * pinned at the top while its tracks scroll by), BPM or energy.
 */
export const LibraryPanel: FC<{
  library: LibraryTrack[];
  /** The picked set track (else the last one), offered as a one-click key pick. */
  last?: LibraryTrack | null;
  /** What that one-click pick is called. */
  lastLabel?: string;
  inSet: Set<string>;
  previewId: string | null;
  refreshing: boolean;
  onRefresh: () => void;
  onPreview: (id: string) => void;
  onAdd: (id: string) => void;
}> = ({
  library,
  last,
  lastLabel = "Last track",
  inSet,
  previewId,
  refreshing,
  onRefresh,
  onPreview,
  onAdd
}) => {
  const { search, phase: pickedPhase } = useSetBuilderStore((s) => s.library);
  const setLibrary = useSetBuilderStore((s) => s.setLibrary);
  const [query] = useDebounce(search, 120);
  const phasesOn = usePlugin("set-phases");
  const phase = phasesOn ? pickedPhase : null;
  const [keysOpen, setKeysOpen] = useState(false);
  const sort = useSetBuilderStore((s) => s.librarySort);
  const keys = useSetBuilderStore((s) => s.libraryKeys);
  const compatible = useSetBuilderStore((s) => s.libraryKeysCompatible);
  const energy = useSetBuilderStore((s) => s.libraryKeysEnergy);
  const setPrefs = useSetBuilderStore((s) => s.set);

  const keyCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of library) if (t.camelot) counts.set(t.camelot, (counts.get(t.camelot) ?? 0) + 1);
    return counts;
  }, [library]);

  // what a search looks in, lower-cased once per library instead of per keystroke and track
  const searchText = useMemo(
    () =>
      new Map(
        library.map((t) => [t.id, `${t.title} ${t.artist ?? ""} ${t.genre ?? ""}`.toLowerCase()])
      ),
    [library]
  );

  // every match, sorted: the list renders only the rows in view, however many there are
  const rows = useMemo(() => {
    const allowedKeys = keys.length ? expandKeys(keys, compatible, energy) : null;
    const words = queryWords(query);
    const matched = library.filter((t) => {
      if (phase && !t.phases.includes(phase)) return false;
      if (allowedKeys && (t.camelot === null || !allowedKeys.has(t.camelot))) return false;
      if (!words.length) return true;
      const text = searchText.get(t.id) ?? "";
      return words.every((w) => text.includes(w) || w === t.id); // or its whole rekordbox ID
    });
    return sortTracks(matched, (t) => t, sort);
  }, [library, searchText, query, phase, keys, compatible, energy, sort]);

  // sorted by key: a heading before each key's tracks
  const grouped = sort.by === "key";
  const { items, itemOfTrack, groupOf } = useMemo(() => {
    const items: Item[] = [];
    /** Row of each track (by its place in `rows`), and of each row's heading. */
    const itemOfTrack: number[] = [];
    const groupOf: number[] = [];
    let group: Extract<Item, { kind: "group" }> | null = null;
    let groupAt = -1;
    for (let n = 0; n < rows.length; n++) {
      const t = rows[n];
      if (grouped && (group === null || group.camelot !== (t.camelot ?? null))) {
        group = { kind: "group", camelot: t.camelot ?? null, count: 0 };
        groupAt = items.length;
        groupOf.push(groupAt);
        items.push(group);
      }
      if (group) group.count++;
      itemOfTrack.push(items.length);
      groupOf.push(groupAt);
      items.push({ kind: "track", track: t, n });
    }
    return { items, itemOfTrack, groupOf };
  }, [rows, grouped]);
  const fromKey = last?.camelot ?? null;

  const scrollRef = useRef<HTMLDivElement>(null);
  const view = useVirtualRows(scrollRef, items.length, ROW_HEIGHT);
  /** Scrolls a row fully into view, below the pinned heading when there is one. */
  const scrollToItem = (index: number) => {
    const el = scrollRef.current;
    if (!el) return;
    const top = index * ROW_HEIGHT;
    const reserve = grouped ? ROW_HEIGHT : 0;
    if (top - reserve < el.scrollTop) el.scrollTop = Math.max(0, top - reserve);
    else if (top + ROW_HEIGHT > el.scrollTop + el.clientHeight)
      el.scrollTop = top + ROW_HEIGHT - el.clientHeight;
  };
  // the heading of the key at the top, pinned once its own heading scrolled away;
  // the next key's heading pushes it up as it arrives
  const topRow = Math.min(items.length - 1, Math.floor(view.scrollTop / ROW_HEIGHT));
  const pinnedAt = grouped && topRow >= 0 ? groupOf[topRow] : -1;
  const pinned = pinnedAt >= 0 ? (items[pinnedAt] as Extract<Item, { kind: "group" }>) : null;
  const nextGroupAt = pinned ? pinnedAt + pinned.count + 1 : -1;
  const pinnedShift = pinned
    ? Math.min(0, nextGroupAt * ROW_HEIGHT - view.scrollTop - ROW_HEIGHT)
    : 0;
  // a new search, filter or sort starts at the top of its results
  const results = JSON.stringify([query, phase, keys, compatible, energy, sort]);
  const shownResults = useRef(results);
  useEffect(() => {
    if (shownResults.current === results) return;
    shownResults.current = results;
    view.scrollToTop();
  }, [results]);
  // back from another page: where the list was left
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = useSetBuilderStore.getState().library.scrollTop;
    return () => setLibrary({ scrollTop: el.scrollTop });
  }, []);

  return (
    <div className="flex flex-col min-h-0 h-full">
      <div className="flex items-center gap-1.5 px-3 py-2 border-b">
        <div className="relative flex-1 min-w-0">
          <LucideSearch className="absolute left-2 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setLibrary({ search: e.target.value })}
            placeholder="Search title, artist, genre…"
            className="h-7 pl-7"
            aria-label="Search library"
          />
        </div>
        <Button
          size="icon-sm"
          variant="ghost"
          onClick={onRefresh}
          disabled={refreshing}
          title="Re-read the rekordbox collection"
          aria-label="Refresh library"
        >
          <LucideRefreshCw className={cn(refreshing && "animate-spin")} />
        </Button>
      </div>
      <div className="flex items-center gap-1 px-3 py-1.5 border-b">
        {phasesOn && (
          <ToggleGroup
            type="single"
            variant="pill"
            size="xs"
            aria-label="Phase"
            value={phase ?? ""}
            onValueChange={(v) => setLibrary({ phase: (v || null) as Phase | null })}
          >
            {phaseItems((label) => `Only the ${label} playlist`)}
          </ToggleGroup>
        )}
        <span className="flex-1" />
        <Toggle
          variant="pill"
          size="xs"
          pressed={keysOpen}
          onPressedChange={setKeysOpen}
          aria-label="Filter by key"
          title="Filter by key on the Camelot wheel"
          className={cn(
            keys.length &&
              "border-primary bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground"
          )}
        >
          <LucideKeyRound />
          {keys.length ? `${keys.join(" ")}${compatible ? " +" : ""}${energy ? " ±" : ""}` : "Key"}
        </Toggle>
      </div>
      {keysOpen && (
        <div className="px-3 py-2 border-b">
          <CamelotPicker
            picked={keys}
            onChange={(libraryKeys) => setPrefs({ libraryKeys })}
            compatible={compatible}
            onCompatibleChange={(libraryKeysCompatible) => setPrefs({ libraryKeysCompatible })}
            energy={energy}
            onEnergyChange={(libraryKeysEnergy) => setPrefs({ libraryKeysEnergy })}
            counts={keyCounts}
            suggest={last?.camelot ? { label: lastLabel, camelot: last.camelot } : null}
          />
        </div>
      )}
      <div className="flex items-center gap-2 px-3 py-1 border-b">
        <SortBar
          sort={sort}
          onChange={(librarySort) => setPrefs({ librarySort })}
          defaultLabel="Library"
        />
        <span className="flex-1" />
        <span className="text-xs text-muted-foreground tabular-nums">
          {rows.length === library.length
            ? `${rows.length} tracks`
            : `${rows.length} of ${library.length}`}
        </span>
      </div>
      <div
        ref={scrollRef}
        role="listbox"
        aria-label="Library"
        tabIndex={0}
        {...{ [TRACK_LIST_ATTR]: "" }}
        aria-activedescendant={
          previewId &&
          items
            .slice(view.start, view.end)
            .some((it) => it.kind === "track" && it.track.id === previewId)
            ? rowId("lib", previewId)
            : undefined
        }
        onKeyDown={trackListKeys({
          ids: rows.map((t) => t.id),
          selectedId: previewId,
          onSelect: onPreview,
          onEnter: onAdd,
          // a row may not be rendered yet (virtualized): scroll by its position
          scrollTo: (i) => scrollToItem(itemOfTrack[i]),
          page: 10
        })}
        className="flex-1 min-h-0 overflow-y-auto px-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
      >
        {pinned && view.scrollTop > pinnedAt * ROW_HEIGHT && (
          // takes no room: the heading floats over the top row
          <div className="sticky top-0 z-10 h-0">
            <KeyGroupHeader
              camelot={pinned.camelot}
              count={pinned.count}
              from={fromKey}
              className="absolute inset-x-0 top-0 shadow-sm"
              style={{ transform: `translateY(${pinnedShift}px)` }}
            />
          </div>
        )}
        <div style={{ height: view.padTop }} aria-hidden />
        {items.slice(view.start, view.end).map((item) => {
          if (item.kind === "group") {
            return (
              <KeyGroupHeader
                key={`g-${item.camelot}`}
                camelot={item.camelot}
                count={item.count}
                from={fromKey}
              />
            );
          }
          const t = item.track;
          return (
            <TrackLine
              key={t.id}
              id={rowId("lib", t.id)}
              track={t}
              posInSet={item.n + 1}
              setSize={rows.length}
              selected={previewId === t.id}
              onSelect={() => onPreview(t.id)}
              onActivate={() => onAdd(t.id)}
              className={cn("h-11", inSet.has(t.id) && "opacity-50")}
              trailing={
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onAdd(t.id);
                  }}
                  className="grid place-items-center size-6 rounded hover:bg-primary hover:text-primary-foreground"
                  aria-label="Add to set"
                  title="Add to set"
                >
                  <LucidePlus className="size-4" />
                </button>
              }
            />
          );
        })}
        <div style={{ height: view.padBottom }} aria-hidden />
        {!rows.length && <p className="p-3 text-sm text-muted-foreground">No tracks found.</p>}
      </div>
    </div>
  );
};
