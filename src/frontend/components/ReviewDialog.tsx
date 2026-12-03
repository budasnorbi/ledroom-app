import { useQuery } from "@tanstack/react-query";
import type { SongSettings } from "@backend/nest/features/led/led.types";
import type { SongsList } from "@backend/nest/features/rekordbox-db/table.types";
import { queryClient, trpc } from "@render/utils/trpc";
import { FC, useMemo, useState } from "react";
import { useBatchStore } from "../store/batch.store";
import { batchQueue, REVIEW_LABELS, ReviewState, reviewState } from "../utils/show-batch";
import { songMatches } from "../utils/song-search";
import { Button } from "./ui/button";
import { Segmented } from "./ui/segmented";
import { Switch } from "./ui/switch";

type Filter = ReviewState | "all";
const FILTERS: Filter[] = ["all", "none", "todo", "redo", "edited", "approved"];
/** Songs listed at most (a library has thousands; the search narrows them down). */
const MAX_ROWS = 500;

/**
 * The library's shows by review state (no show, to review, redo, edited,
 * approved): pick a song to open it, and generate shows for every song that has
 * none or is marked for redo (a batch run; approved and edited shows stay).
 */
export const ReviewDialog: FC<{
  openSongId: string | null;
  onOpen: (song: SongsList[number]) => void;
}> = ({ openSongId, onOpen }) => {
  const songs = useQuery(trpc.getSongsList.queryOptions(undefined, { staleTime: Infinity }));
  const counts = useQuery(trpc.ledRegionCounts.queryOptions());
  const settingsList = useQuery(trpc.listSongSettings.queryOptions());
  const devices = useQuery(trpc.wledListDevices.queryOptions());
  const deviceId = devices.data?.[0]?.id ?? "";
  const catalog = useQuery(
    trpc.wledGetCatalog.queryOptions({ deviceId }, { enabled: !!deviceId, staleTime: Infinity })
  );
  const batch = useBatchStore();
  const [filter, setFilter] = useState<Filter>("todo");
  const [useAi, setUseAi] = useState(false);
  const [search, setSearch] = useState("");

  const settings = useMemo(
    () =>
      Object.fromEntries((settingsList.data ?? []).map((s) => [s.songId, s])) as Record<
        string,
        SongSettings
      >,
    [settingsList.data]
  );
  const rows = useMemo(
    () =>
      (songs.data ?? []).map((song) => ({
        song,
        state: reviewState(counts.data?.[song.ID] ?? 0, settings[song.ID]),
        note: settings[song.ID]?.note
      })),
    [songs.data, counts.data, settings]
  );
  const tally = useMemo(() => {
    const t: Record<Filter, number> = {
      all: rows.length,
      none: 0,
      todo: 0,
      redo: 0,
      edited: 0,
      approved: 0
    };
    for (const r of rows) t[r.state]++;
    return t;
  }, [rows]);
  const shown = useMemo(() => {
    const query = search.trim().toLowerCase();
    return rows.filter(
      (r) => (filter === "all" || r.state === filter) && songMatches(r.song, query)
    );
  }, [rows, filter, search]);
  const queue = useMemo(
    () =>
      batchQueue(
        rows.map((r) => r.song.ID),
        counts.data ?? {},
        settings,
        openSongId
      ),
    [rows, counts.data, settings, openSongId]
  );
  const title = (id: string) => songs.data?.find((s) => s.ID === id)?.Title ?? id;

  const start = () => {
    if (!catalog.data) return;
    batch.start(
      { songIds: queue, deviceId, catalog: catalog.data, useStems: true, useAi },
      // the list follows the run
      () => {
        void queryClient.invalidateQueries(trpc.ledRegionCounts.queryFilter());
        void queryClient.invalidateQueries(trpc.listSongSettings.queryFilter());
      }
    );
  };

  return (
    <div className="flex flex-col gap-3 p-5 text-sm max-h-[80vh]">
      <h2 className="text-base font-semibold">Review shows</h2>

      <div className="flex flex-col gap-2 p-3 border rounded-lg">
        {batch.running ? (
          <>
            <div className="flex items-center justify-between gap-2">
              <span>
                {/* the last song is done a moment before the run ends: never "6 of 5" */}
                Generating {Math.min(batch.done + 1, batch.total)} of {batch.total}…
              </span>
              <Button variant="outline" size="sm" onClick={batch.stop}>
                Stop
              </Button>
            </div>
            <progress className="w-full accent-primary" max={batch.total} value={batch.done} />
          </>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-muted-foreground">
              {queue.length} songs without a show or marked for redo
            </span>
            <span className="flex items-center gap-3">
              <span title="Ask the local AI for every song: better looks, but minutes a song">
                <Switch checked={useAi} onChange={setUseAi} label="AI" className="text-xs" />
              </span>
              <Button size="sm" disabled={!queue.length || !catalog.data} onClick={start}>
                Generate {queue.length} shows
              </Button>
            </span>
          </div>
        )}
        {!batch.running && batch.total > 0 && (
          <span className="text-xs text-muted-foreground" data-batch-result>
            Last run: {batch.done - batch.failures.length} of {batch.total} generated
            {batch.failures.length ? `, ${batch.failures.length} failed` : ""}
          </span>
        )}
        {batch.failures.length > 0 && (
          <details className="text-xs">
            <summary className="cursor-pointer text-destructive">
              {batch.failures.length} failed
            </summary>
            <ul className="mt-1 overflow-y-auto max-h-24">
              {batch.failures.map((f) => (
                <li key={f.songId}>
                  {title(f.songId)}: {f.error}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>

      <input
        type="search"
        aria-label="Search songs"
        placeholder="Search songs or artists…"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        className="h-8 px-2 text-sm border rounded-lg border-input bg-background outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <Segmented<Filter>
        aria-label="Review state"
        value={filter}
        onChange={setFilter}
        className="flex-wrap"
        options={FILTERS.map((f) => ({
          value: f,
          label: `${f === "all" ? "All" : REVIEW_LABELS[f]} ${tally[f]}`
        }))}
      />
      <ul className="flex flex-col overflow-y-auto border rounded-lg min-h-24" role="list">
        {shown.slice(0, MAX_ROWS).map(({ song, state, note }) => (
          <li key={song.ID}>
            <button
              type="button"
              className="flex items-center justify-between w-full gap-3 px-3 py-1.5 text-left hover:bg-accent"
              onClick={() => onOpen(song)}
            >
              <span className="min-w-0 truncate">
                {song.Title}
                {song.Artist && <span className="text-muted-foreground"> · {song.Artist}</span>}
              </span>
              <span className="flex items-center min-w-0 gap-2 text-xs shrink-0 text-muted-foreground">
                {note && (
                  <span className="truncate max-w-40" title={note}>
                    {note}
                  </span>
                )}
                {REVIEW_LABELS[state]}
              </span>
            </button>
          </li>
        ))}
        {!shown.length && (
          <li className="px-3 py-2 text-muted-foreground">
            {songs.isLoading
              ? "Loading the library…"
              : search.trim()
                ? `No songs match "${search.trim()}".`
                : "No songs here."}
          </li>
        )}
      </ul>
      {shown.length > MAX_ROWS && (
        <span className="text-xs text-muted-foreground" data-truncated>
          Showing the first {MAX_ROWS} of {shown.length} songs. Search to find the others.
        </span>
      )}
    </div>
  );
};
