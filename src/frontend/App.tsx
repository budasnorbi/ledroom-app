import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";

import { SongsList } from "@backend/nest/features/rekordbox-db/table.types";
import { LucideAudioWaveform, LucideFileQuestion, LucideMusic, LucideSettings } from "lucide-react";
import { useDebounce } from "use-debounce";
import {
  COLUMNS_QUERY,
  LayoutSplitter,
  MIN_TIMELINE_HEIGHT,
  MIN_TIMELINE_WIDTH,
  SPLITTER_SIZE,
  useMediaQuery,
  useStageSize
} from "./components/LayoutSplitter";
import { LedStageEditor } from "./components/LedStageEditor";
import { AutomationLanes } from "./components/curve-lanes/AutomationLanes";
import { CurveHelp } from "./components/CurveHelp";
import { DjDecks } from "./components/DjDecks";
import { EffectBank } from "./components/EffectBank";
import { useDjStore } from "./store/dj.store";
import { PreviewModeSwitch } from "./components/PreviewModeSwitch";
import { SongPalette } from "./components/SongPalette";
import { ShowFileButtons } from "./components/ShowFileButtons";
import { ApproveButton } from "./components/ApproveButton";
import { NoShowNote } from "./components/NoShowNote";
import { RekordboxVersion } from "./components/RekordboxVersion";
import { PluginSlot } from "./plugins";
import { usePlugin } from "./plugins/use-plugin";
import { PlayerTransport } from "./components/PlayerTransport";
import { StripHealth } from "./components/StripHealth";
import { LoopBand } from "./components/LoopBand";
import { SelectedRegionEditor } from "./components/RegionEditor";
import { SettingsDialog } from "./components/SettingsDialog";
import { SetupCard, WelcomeScreen } from "./components/setup/Setup";
import { VolumeControl } from "./components/VolumeControl";
import { SetBuilderPage } from "./components/set-builder/SetBuilderPage";
import { AskAboutLibrary } from "./components/set-builder/SetPanel";
import { SongRequestsPage } from "./components/song-requests/SongRequestsPage";
import { Segmented } from "./components/ui/segmented";
import { Button } from "./components/ui/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList
} from "./components/ui/combobox";
import { Dialog, DialogContent, DialogTrigger } from "./components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "./components/ui/select";
import { Toaster } from "./components/ui/sonner";
import { EqualizerLoader, LoadError } from "./components/ui/loading";
import { WavesurferPlayer } from "./components/WavesurferPlayer";
import { useWavesurferStore } from "./store/wavesurfer.store";
import { cn } from "./utils/cn";
import { focusPlayer, PLAYER_FOCUS_ID } from "./utils/player-focus";
import { useShowLog } from "./utils/show-log";
import { songMatches } from "./utils/song-search";
import { useSongStructure } from "./utils/use-song-structure";
import { queryClient, trpc } from "./utils/trpc";

/** Last opened song, so the app reopens it (per user, in this browser profile). */
const LAST_SONG_KEY = "ledroom.lastSong";
const readLastSong = (): SongsList[number] | null => {
  try {
    const stored = localStorage.getItem(LAST_SONG_KEY);
    return stored ? (JSON.parse(stored) as SongsList[number]) : null;
  } catch {
    return null;
  }
};

/** The playlist picker's value for the whole library (Select items can't be empty). */
const ALL_SONGS = "all";

/** The app's pages: the LED show editor, the DJ set builder and the party song requests. */
type Page = "show" | "sets" | "requests";
const PAGE_KEY = "ledroom.page";
/** null: no page remembered (first launch, or never switched): the welcome screen may show. */
const readPage = (): Page | null => {
  try {
    const stored = localStorage.getItem(PAGE_KEY);
    return stored === "show" || stored === "sets" || stored === "requests" ? stored : null;
  } catch {
    return null;
  }
};

function App() {
  // what each tab needs (setup cards) and whether this is the first launch (welcome screen)
  const config = useQuery(trpc.appConfigStatus.queryOptions());
  const welcomeSeen = useMutation(trpc.appWelcomeSeen.mutationOptions());
  const [storedPage, setPageState] = useState<Page | null>(readPage);
  // the setup preview (LEDROOM_PREVIEW_SETUP) shows the welcome screen even with a page remembered
  const [picked, setPicked] = useState(false);
  const welcome =
    config.data?.firstLaunch === true && (storedPage === null || (config.data.preview && !picked));
  const page: Page = storedPage ?? "show";
  const setPage = (next: Page) => {
    if (welcome) welcomeSeen.mutate();
    setPicked(true);
    setPageState(next);
    try {
      localStorage.setItem(PAGE_KEY, next);
    } catch {
      // not remembered: the show page opens next time
    }
  };
  const rekordboxReady = !!config.data?.rekordbox;

  // The library only changes when rekordbox does: read again when the DJ comes back to this
  // window. (React Query's own check waits for the page to be hidden, which it never is here:
  // backgroundThrottling is off, see index.ts.)
  useEffect(() => {
    const reread = () => {
      void queryClient.invalidateQueries(trpc.getSongsList.queryFilter());
      void queryClient.invalidateQueries(trpc.getPlaylists.queryFilter());
      // another rekordbox may have been opened
      void queryClient.invalidateQueries(trpc.dependenciesStatus.queryFilter());
    };
    window.addEventListener("focus", reread);
    return () => window.removeEventListener("focus", reread);
  }, []);
  const songsList = useQuery(
    trpc.getSongsList.queryOptions(undefined, {
      staleTime: Infinity,
      refetchOnWindowFocus: false,
      enabled: rekordboxReady
    })
  );

  // The backend starts with the show on: tell it the remembered "Show lights" mode once,
  // whichever page the app opens on.
  const setShowEnabled = useMutation(trpc.ledSetEnabled.mutationOptions());
  useEffect(() => {
    const { livePreview, stripsOn } = useWavesurferStore.getState();
    setShowEnabled.mutate({ enabled: livePreview && stripsOn });
  }, []);

  // Devices changed by the backend (a strip found under a new IP): refetch, so no
  // panel saves its stale copy back over the change.
  // optional: after a hot reload the preload may still be the one from before this channel
  useEffect(
    () =>
      window.electron.onWledDevices?.(() =>
        queryClient.invalidateQueries(trpc.wledListDevices.queryFilter())
      ),
    []
  );
  // a strip came back with another effect list (new firmware): every picker reloads it
  useEffect(
    () =>
      window.electron.onWledCatalog?.((deviceId) =>
        queryClient.invalidateQueries(trpc.wledGetCatalog.queryFilter({ deviceId }))
      ),
    []
  );

  // the Set Builder's library, fetched while the app is idle: switching pages is then instant
  useEffect(() => {
    if (!rekordboxReady) return;
    const prefetch = () =>
      void queryClient
        .prefetchQuery(trpc.setsLibrary.queryOptions(undefined, { staleTime: Infinity }))
        .catch(() => undefined);
    if (typeof requestIdleCallback === "function") {
      const id = requestIdleCallback(prefetch, { timeout: 3000 });
      return () => cancelIdleCallback(id);
    }
    const timer = setTimeout(prefetch, 1000);
    return () => clearTimeout(timer);
  }, [rekordboxReady]);

  const bpm = useWavesurferStore((s) => s.bpm);
  const feedback = usePlugin("show-feedback");
  const reviewing = useWavesurferStore((s) => s.reviewing) && feedback;

  const mainRef = useRef<HTMLElement>(null);
  // wide windows: the stage in a column beside the timeline; narrow ones: under it
  const columns = useMediaQuery(COLUMNS_QUERY);
  const stageSizes = { stacked: useStageSize("stacked"), columns: useStageSize("columns") };
  const [stageSize, setStageSize, saveStageSize] = stageSizes[columns ? "columns" : "stacked"];

  const [selectedSong, setSelectedSong] = useState<SongsList[number] | null>(readLastSong);
  const [searchValue, setSearchValue] = useState(selectedSong?.Title ?? "");
  const [debouncedSearchValue] = useDebounce(searchValue, 150);
  // the open song's regions are logged as training data (show-log.ts)
  const logsShows = usePlugin("show-log");
  useShowLog(logsShows ? (selectedSong?.ID ?? null) : null);
  const selectSong = (song: SongsList[number]) => {
    setSelectedSong(song);
    // the box follows the open song, unless something is being searched in it
    setSearchValue((text) => (text === (selectedSong?.Title ?? "") ? (song.Title ?? "") : text));
    try {
      localStorage.setItem(LAST_SONG_KEY, JSON.stringify(song));
    } catch {
      // storage unavailable: the song just isn't remembered
    }
  };

  // the song search can be narrowed to a rekordbox playlist (ALL_SONGS: the whole library)
  const playlists = useQuery(
    trpc.getPlaylists.queryOptions(undefined, { enabled: rekordboxReady })
  );
  const [playlistId, setPlaylistId] = useState(ALL_SONGS);
  const playlist = playlists.data?.find((p) => p.id === playlistId);

  const comboboxItems = useMemo(() => {
    if (!songsList.data) return [];
    // the box shows the open song's title: that is not a search, so the whole list shows
    const query =
      debouncedSearchValue === selectedSong?.Title ? "" : debouncedSearchValue.toLowerCase();
    if (playlist) {
      // the whole playlist, in its own order
      const byId = new Map(songsList.data.map((song) => [song.ID, song]));
      // (a track in it twice shows once: the rows are keyed by song)
      const songs = [...new Set(playlist.songIds)].flatMap((id) => byId.get(id) ?? []);
      return query ? songs.filter((song) => songMatches(song, query)) : songs;
    }

    if (!query) {
      // an empty box: the first 100; the open song's title: 100 around it, the list opens there
      const open = debouncedSearchValue
        ? songsList.data.findIndex((song) => song.ID === selectedSong?.ID)
        : 0;
      const start = Math.max(0, Math.min(open - 50, songsList.data.length - 100));
      return songsList.data.slice(start, start + 100);
    }

    return songsList.data.filter((song) => songMatches(song, query)).slice(0, 100); // cap results
  }, [songsList.data, debouncedSearchValue, playlist, selectedSong?.ID, selectedSong?.Title]);

  // The remembered song as the library has it now (artist, artwork); a track removed
  // from rekordbox since is no longer opened.
  useEffect(() => {
    if (!songsList.data || !selectedSong) return;
    const current = songsList.data.find((s) => s.ID === selectedSong.ID);
    if (!current) {
      setSelectedSong(null);
      setSearchValue((text) => (text === selectedSong.Title ? "" : text)); // no search for it
    } else if (JSON.stringify(current) !== JSON.stringify(selectedSong)) selectSong(current);
  }, [songsList.data]);

  // DJ mode: the main player shows the song on rekordbox deck 1
  const djEnabled = useDjStore((s) => s.enabled);
  const deck1Song = useDjStore((s) => s.decks?.decks[0]?.songId ?? null);
  /** The deck song last switched to: another one picked since stays open. */
  const followed = useRef<string | null>(null);
  useEffect(() => {
    if (!djEnabled || !deck1Song) followed.current = null;
    else if (deck1Song !== followed.current) {
      const song = songsList.data?.find((s) => s.ID === deck1Song);
      if (!song) return; // not in the list yet
      followed.current = deck1Song;
      if (deck1Song !== selectedSong?.ID) selectSong(song);
    }
  }, [djEnabled, deck1Song, songsList.data]);

  if (config.isLoading) return <StartupScreen />;
  if (config.isError) {
    return (
      <div className="flex items-center justify-center w-full h-full">
        <LoadError
          className="h-auto"
          title="Could not start LEDroom"
          detail={config.error.message}
          onRetry={() => void config.refetch()}
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col w-full h-full">
      <Toaster position="bottom-right" />
      <AskAboutLibrary />

      {/* top bar: the song search fills the room the sides leave, so it never runs under the buttons.
          In DJ mode the decks take a row of their own below (DjDecks) */}
      <header className="flex flex-wrap items-center gap-2 2xl:gap-3 px-3 border-b min-h-12 py-1 shrink-0 bg-toolbar text-toolbar-foreground">
        <div className="flex items-center gap-2 pr-1 font-semibold tracking-tight shrink-0">
          <LucideAudioWaveform className="size-5 text-primary" />
          LEDroom
        </div>
        <Segmented
          // nothing chosen yet on the welcome screen
          value={welcome ? ("" as Page) : page}
          onChange={setPage}
          aria-label="Page"
          className="shrink-0"
          options={[
            { value: "show", label: "LED Show" },
            { value: "sets", label: "Set Builder" },
            { value: "requests", label: "Song Requests" }
          ]}
        />
        {(page !== "show" || welcome || !rekordboxReady) && <div className="flex-1" />}
        <div
          className={cn(
            // never narrower than what is in it, or it runs over the buttons beside it
            "flex-1 min-w-70 flex justify-center gap-2",
            (page !== "show" || welcome || !rekordboxReady) && "hidden"
          )}
        >
          <Select value={playlist ? playlistId : ALL_SONGS} onValueChange={setPlaylistId}>
            <SelectTrigger
              aria-label="Playlist"
              // the box is too narrow for many names
              title={playlist?.name}
              className="w-32 shrink-0"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_SONGS}>All songs</SelectItem>
              {playlists.data?.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <div className="w-full min-w-36">
            <Combobox
              items={comboboxItems}
              // Items are already filtered above. Base UI's default filter would also JSON.stringify
              // every song object per keystroke, since it can't otherwise tell what their label is.
              filter={null}
              itemToStringLabel={(item: SongsList[number]) => item.Title ?? ""}
              isItemEqualToValue={(item, value) => item.ID === value.ID}
              onInputValueChange={setSearchValue}
              inputValue={searchValue}
              onValueChange={(song) => {
                if (!song) return;
                selectSong(song);
                focusPlayer();
              }}
              value={selectedSong}
            >
              <ComboboxInput
                placeholder={playlist ? `Search ${playlist.name}…` : "Search songs or artists…"}
                aria-label="Search songs or artists"
              />
              {/* never narrower than a readable title, even when the search box is squeezed */}
              <ComboboxContent className="min-w-[max(var(--anchor-width),26rem)]">
                <ComboboxEmpty>No song found.</ComboboxEmpty>
                <ComboboxList>
                  {(item: SongsList[number]) => (
                    <ComboboxItem key={item.ID} value={item}>
                      <div className="flex items-center gap-2.5 w-full min-w-0">
                        <SongCover src={item.ImagePath} className="size-8" />
                        <span className="flex flex-col min-w-0">
                          <span className="text-sm truncate">{item.Title}</span>
                          {item.Artist && (
                            <span className="text-xs truncate text-muted-foreground">
                              {item.Artist}
                            </span>
                          )}
                        </span>
                      </div>
                    </ComboboxItem>
                  )}
                </ComboboxList>
              </ComboboxContent>
            </Combobox>
          </div>
        </div>
        <div className="contents">
          <DjDecks />
          {page === "show" && !welcome && rekordboxReady && (
            <>
              <VolumeControl />
              <PreviewModeSwitch />
            </>
          )}
          <Dialog>
            <DialogTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className="ml-auto"
                title="Settings"
                aria-label="Settings"
              >
                <LucideSettings />
              </Button>
            </DialogTrigger>
            <DialogContent className="p-0 sm:max-w-md">
              <SettingsDialog />
            </DialogContent>
          </Dialog>
        </div>
      </header>
      <RekordboxVersion />

      {/*
        DAW-style layout: the timeline (waveform, curves) with the selected region's
        settings under the song header; the stage as a live monitor in a column on
        the right (along the bottom in narrow windows).
      */}
      {welcome ? (
        <WelcomeScreen onPick={setPage} />
      ) : page === "sets" ? (
        rekordboxReady ? (
          <SetBuilderPage />
        ) : (
          <SetupCard tab="sets" />
        )
      ) : page === "requests" ? (
        config.data?.requests ? (
          <SongRequestsPage />
        ) : (
          <SetupCard tab="requests" />
        )
      ) : !rekordboxReady ? (
        <SetupCard tab="show" />
      ) : songsList.isLoading ? (
        <StartupScreen />
      ) : songsList.isError && !songsList.data ? (
        <div className="flex items-center justify-center flex-1">
          <LoadError
            className="h-auto"
            title="Could not read your rekordbox library"
            detail={
              `${songsList.error.message || "The rekordbox database could not be opened"}. ` +
              "Check the rekordbox folder in Settings, and MAIN_VITE_REKORDBOX_DB_DECRYPT_KEY in .env."
            }
            onRetry={() => void songsList.refetch()}
          />
        </div>
      ) : (
        <main
          ref={mainRef}
          className={cn("flex flex-1 min-h-0 p-3", columns ? "flex-row" : "flex-col")}
        >
          {/* timeline: song and region settings, waveform, minimap, curve lanes */}
          <section className="flex flex-col flex-1 min-w-0 min-h-0 overflow-y-auto border rounded-xl bg-card text-card-foreground">
            {selectedSong ? (
              <>
                {/* the buttons take a row of their own before they squeeze the title away */}
                <div className="flex flex-wrap items-center min-h-[52px] gap-x-3 gap-y-2 px-3 mt-3 mb-2">
                  <div className="flex items-center flex-1 gap-3 min-w-0 basis-60">
                    <SongCover src={selectedSong.ImagePath} className="size-10" />
                    <div className="min-w-0">
                      <div
                        className="font-semibold truncate"
                        data-testid="song-title"
                        title={selectedSong.Title ?? undefined}
                      >
                        {selectedSong.Title}
                      </div>
                      {(selectedSong.Artist || bpm) && (
                        <div className="text-xs truncate text-muted-foreground tabular-nums">
                          {[selectedSong.Artist, bpm && `${bpm.toFixed(1)} BPM`]
                            .filter(Boolean)
                            .join(" · ")}
                        </div>
                      )}
                      <NoShowNote songId={selectedSong.ID} />
                    </div>
                    {/* stacked: height is scarce and the header is wide, so no row of its own */}
                    {!columns && <PlayerTransport />}
                  </div>
                  <div className="flex items-center gap-2 ml-auto shrink-0 whitespace-nowrap">
                    <SongStructure songId={selectedSong.ID} />
                    <ApproveButton songId={selectedSong.ID} />
                    <PluginSlot
                      slot="song"
                      props={{ songId: selectedSong.ID, title: selectedSong.Title ?? "" }}
                    />
                    <SongPalette songId={selectedSong.ID} />
                    <EffectBank songId={selectedSong.ID} />
                    <ShowFileButtons
                      key={selectedSong.ID}
                      songId={selectedSong.ID}
                      title={selectedSong.Title ?? ""}
                      artist={selectedSong.Artist ?? ""}
                    />
                    <CurveHelp />
                  </div>
                </div>
                {/* the selected region's settings, on their own line */}
                <div className="px-3 pt-2 mb-2 border-t">
                  {reviewing ? (
                    <PluginSlot
                      slot="review"
                      props={{ songId: selectedSong.ID, title: selectedSong.Title ?? "" }}
                    />
                  ) : (
                    <SelectedRegionEditor />
                  )}
                </div>
                {/* focusable, so the player's keyboard shortcuts work after picking a song or effect */}
                <div
                  id={PLAYER_FOCUS_ID}
                  tabIndex={-1}
                  className="flex flex-col flex-1 min-h-0 px-3 pb-3 outline-none"
                >
                  {columns && (
                    <div className="mb-2 shrink-0">
                      <PlayerTransport />
                    </div>
                  )}
                  <div className="relative shrink-0">
                    <WavesurferPlayer key={selectedSong.ID} songId={selectedSong.ID} />
                    <LoopBand />
                  </div>
                  {/* only the lanes scroll; the thin scrollbar sits in the right padding so the lanes keep the waveform's width.
                      At least 160 px: in a short window the whole column scrolls instead of the lanes vanishing */}
                  <div className="flex-1 min-h-40 -mr-3 overflow-x-hidden overflow-y-auto [scrollbar-width:thin]">
                    <AutomationLanes />
                  </div>
                </div>
              </>
            ) : (
              <div className="flex flex-col items-center justify-center flex-1 gap-2 py-16 text-muted-foreground">
                <LucideMusic className="size-8" />
                Pick a song to start
              </div>
            )}
          </section>

          <LayoutSplitter
            layout={columns ? "columns" : "stacked"}
            size={stageSize}
            // the main area's inner length: its padding (2 × 12 px) and the bar (12 px) left out
            total={() =>
              ((columns ? mainRef.current?.clientWidth : mainRef.current?.clientHeight) ?? 0) - 36
            }
            onResize={setStageSize}
            onDone={saveStageSize}
          />

          {/* stage monitor + editor */}
          {/* a size saved on a bigger window must not squeeze the timeline out of a smaller one */}
          <Panel
            title="Stage"
            actions={<StripHealth />}
            className="shrink-0"
            style={
              columns
                ? {
                    width: stageSize,
                    maxWidth: `calc(100% - ${MIN_TIMELINE_WIDTH + SPLITTER_SIZE}px)`
                  }
                : {
                    height: stageSize,
                    maxHeight: `calc(100% - ${MIN_TIMELINE_HEIGHT + SPLITTER_SIZE}px)`
                  }
            }
          >
            <LedStageEditor />
          </Panel>
        </main>
      )}
    </div>
  );
}

/** Detects the open song's structure, which the minimap, region tints and show log read. */
function SongStructure({ songId }: { songId: string }) {
  useSongStructure(songId);
  return null;
}

/** Logo and equalizer while the app or the rekordbox library loads. */
function StartupScreen() {
  return (
    <div className="flex flex-col items-center justify-center flex-1 w-full h-full gap-5">
      <div className="flex items-center gap-2 text-xl font-semibold tracking-tight">
        <LucideAudioWaveform className="size-7 text-primary" />
        LEDroom
      </div>
      <EqualizerLoader bars={7} className="h-10 gap-1.5" />
      <div className="text-sm text-muted-foreground">Loading your rekordbox library…</div>
    </div>
  );
}

/** Card with a small header row; the body scrolls on its own. */
function Panel({
  title,
  actions,
  className,
  style,
  children
}: {
  title: string;
  actions?: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}) {
  return (
    <section
      className={cn(
        "flex flex-col min-h-0 border rounded-xl bg-card text-card-foreground",
        className
      )}
      style={style}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-2 pb-1 min-h-9">
        <h2 className="text-xs font-semibold tracking-wider uppercase text-muted-foreground">
          {title}
        </h2>
        {actions}
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto">{children}</div>
    </section>
  );
}

/** Rekordbox artwork, or a placeholder icon. */
function SongCover({ src, className }: { src: string | null; className?: string }) {
  return src ? (
    <img
      src={src}
      // decorative: the title is right next to it
      alt=""
      loading="lazy"
      decoding="async"
      className={cn("object-cover rounded shrink-0 bg-muted", className)}
    />
  ) : (
    <div className={cn("flex items-center justify-center rounded bg-muted shrink-0", className)}>
      <LucideFileQuestion className="size-4 text-muted-foreground" />
    </div>
  );
}

export default App;
