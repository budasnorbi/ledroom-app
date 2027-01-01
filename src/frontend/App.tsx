import { useMutation, useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";

import { SongsList } from "@backend/nest/features/rekordbox-db/table.types";
import { LucideAudioWaveform, LucideCopy, LucideMusic, LucideSettings } from "lucide-react";
import { toast } from "sonner";
import {
  LayoutSplitter,
  MIN_TIMELINE_HEIGHT,
  SPLITTER_SIZE,
  useStageHeight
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
import { ArrangementOkButton } from "./components/ArrangementOkButton";
import { OutOfSync } from "./components/OutOfSync";
import { ShowConflicts } from "./components/ShowConflicts";
import { NoShowNote } from "./components/NoShowNote";
import { RekordboxVersion } from "./components/RekordboxVersion";
import { PluginSlot } from "./plugins";
import { usePlugin } from "./plugins/use-plugin";
import { PlayerTransport } from "./components/PlayerTransport";
import { BarRuler } from "./components/BarRuler";
import { SongCover, SongList } from "./components/SongList";
import { LoopBand } from "./components/LoopBand";
import { SelectedRegionEditor } from "./components/RegionEditor";
import { SettingsPage } from "./components/SettingsPage";
import { SetupCard, WelcomeScreen } from "./components/setup/Setup";
import { VolumeControl } from "./components/VolumeControl";
import { SetBuilderPage } from "./components/set-builder/SetBuilderPage";
import { AskAboutLibrary } from "./components/set-builder/SetPanel";
import { SongRequestsPage } from "./components/song-requests/SongRequestsPage";
import { Segmented } from "./components/ui/segmented";
import { Button } from "./components/ui/button";
import { Toaster } from "./components/ui/sonner";
import { EqualizerLoader, LoadError } from "./components/ui/loading";
import { WavesurferPlayer } from "./components/WavesurferPlayer";
import { useWavesurferStore } from "./store/wavesurfer.store";
import { useArrangementReview } from "./utils/arrangement-review";
import { cn } from "./utils/cn";
import { focusPlayer, PLAYER_FOCUS_ID } from "./utils/player-focus";
import { useShowLog } from "./utils/show-log";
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

/** Copies the song's rekordbox ID; the number is in the tooltip, the title needs the room. */
function SongId({ id }: { id: string }) {
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      className="size-5 shrink-0 text-muted-foreground"
      title={`Copy song ID ${id}`}
      aria-label={`Copy song ID ${id}`}
      onClick={() =>
        navigator.clipboard
          .writeText(id)
          .then(() => toast(`Copied song ID ${id}`))
          .catch(() => toast.error("Could not copy the song ID"))
      }
    >
      <LucideCopy className="size-3" />
    </Button>
  );
}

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
  /** Settings lie over the open page, which stays loaded: music and lights go on. */
  const [settings, setSettings] = useState(false);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const closeSettings = useCallback(() => {
    setSettings(false);
    settingsButton.current?.focus();
  }, []);
  const setPage = (next: Page) => {
    setSettings(false);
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
      window.electron.onWledDevices?.(() => {
        // with what the NAS sync may have changed: stages, looks, the rekordbox library
        for (const { queryKey } of [
          trpc.wledListDevices.queryFilter(),
          trpc.stageList.queryFilter(),
          trpc.stageObjects.queryFilter(),
          trpc.stripGroups.queryFilter(),
          trpc.looks.queryFilter(),
          trpc.getSongsList.queryFilter(),
          trpc.getPlaylists.queryFilter(),
          trpc.setsLibrary.queryFilter()
        ])
          void queryClient.invalidateQueries({ queryKey });
      }),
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

  const mainRef = useRef<HTMLElement>(null);
  const [stageHeight, setStageHeight, saveStageHeight] = useStageHeight();

  const [selectedSong, setSelectedSong] = useState<SongsList[number] | null>(readLastSong);
  /** The open song's arrangement is being checked: nothing about effects is shown. */
  const arrangement = useArrangementReview(selectedSong?.ID ?? null);
  // the open song's regions are logged as training data (show-log.ts)
  const logsShows = usePlugin("show-log");
  useShowLog(logsShows ? (selectedSong?.ID ?? null) : null);
  const selectSong = (song: SongsList[number]) => {
    setSelectedSong(song);
    try {
      localStorage.setItem(LAST_SONG_KEY, JSON.stringify(song));
    } catch {
      // storage unavailable: the song just isn't remembered
    }
  };

  // The remembered song as the library has it now (artist, artwork); a track removed
  // from rekordbox since is no longer opened.
  useEffect(() => {
    if (!songsList.data || !selectedSong) return;
    const current = songsList.data.find((s) => s.ID === selectedSong.ID);
    if (!current) setSelectedSong(null);
    else if (JSON.stringify(current) !== JSON.stringify(selectedSong)) selectSong(current);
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

  /** The LED Show page itself, not its setup card or the welcome screen. */
  const showOpen = page === "show" && !welcome && rekordboxReady;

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
      <OutOfSync />
      <ShowConflicts />
      <Toaster position="bottom-right" />
      <AskAboutLibrary />

      {/* top bar: the pages, the open song, its transport, where the show goes.
          In DJ mode the decks take a row of their own below (DjDecks) */}
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2 py-1.5 min-h-13 shrink-0">
        <div className="flex items-center gap-2 pl-3 text-sm font-bold shrink-0">
          <LucideAudioWaveform className="size-4.5" />
          LEDroom
        </div>
        <Segmented
          // nothing chosen yet on the welcome screen; in Settings a click goes back to a page
          value={welcome || settings ? ("" as Page) : page}
          onChange={setPage}
          aria-label="Page"
          options={[
            { value: "show", label: "LED Show" },
            { value: "sets", label: "Set Builder" },
            { value: "requests", label: "Song Requests" }
          ]}
        />
        {showOpen && selectedSong ? (
          <>
            <div className="flex items-center flex-1 min-w-0 gap-2.5 pl-3 border-l border-input basis-36">
              <SongCover src={selectedSong.ImagePath} className="size-9" />
              <div className="min-w-0 leading-tight">
                <div className="flex items-center gap-1">
                  <div
                    className="text-sm font-semibold truncate"
                    data-testid="song-title"
                    title={selectedSong.Title ?? undefined}
                  >
                    {selectedSong.Title}
                  </div>
                  <SongId id={selectedSong.ID} />
                </div>
                {(selectedSong.Artist || bpm) && (
                  <div className="text-xs truncate text-muted-foreground tabular-nums">
                    {[selectedSong.Artist, bpm && `${bpm.toFixed(1)} BPM`]
                      .filter(Boolean)
                      .join(", ")}
                  </div>
                )}
                <NoShowNote songId={selectedSong.ID} />
              </div>
            </div>
            <PlayerTransport />
          </>
        ) : (
          <div className="flex-1" />
        )}
        <DjDecks />
        <div className="ml-auto flex items-center gap-2">
          {showOpen && (
            <>
              <VolumeControl />
              <PreviewModeSwitch />
            </>
          )}
          <Button
            ref={settingsButton}
            variant={settings ? "secondary" : "ghost"}
            size="icon-sm"
            title="Settings"
            aria-label="Settings"
            aria-pressed={settings}
            onClick={() => setSettings(!settings)}
          >
            <LucideSettings />
          </Button>
        </div>
      </header>
      <RekordboxVersion />

      {/*
        Editor layout: songs and stage side by side; under them the timeline (waveform,
        curves), the selected region's settings in its toolbar.
      */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div inert={settings} className="isolate flex min-h-0 flex-1 flex-col">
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
              className="flex flex-col flex-1 min-h-0 mx-2 mb-2 text-card-foreground"
            >
              <div
                className="grid shrink-0 gap-2 grid-cols-[clamp(180px,16vw,280px)_minmax(0,1fr)]"
                // a height saved in a bigger window must not squeeze the timeline out of a smaller one
                style={{
                  height: stageHeight,
                  maxHeight: `calc(100% - ${MIN_TIMELINE_HEIGHT + SPLITTER_SIZE}px)`
                }}
              >
                <SongList
                  songs={songsList.data ?? []}
                  open={selectedSong}
                  onOpen={(song) => {
                    selectSong(song);
                    focusPlayer();
                  }}
                />
                <section aria-label="Stage" className="min-h-0 overflow-y-auto rounded-xl bg-card">
                  <LedStageEditor />
                </section>
              </div>

              <LayoutSplitter
                size={stageHeight}
                total={() => (mainRef.current?.clientHeight ?? 0) - SPLITTER_SIZE}
                onResize={setStageHeight}
                onDone={saveStageHeight}
              />

              {/* timeline: song tools, waveform, minimap, curve lanes; lane names in the left column */}
              {selectedSong ? (
                <div className="flex flex-1 min-h-0 overflow-hidden rounded-xl bg-card">
                  <section
                    aria-label="Timeline"
                    className="flex flex-col flex-1 min-w-0 min-h-0 overflow-y-auto [--gutter:140px]"
                  >
                    {/* the song's tools, and between them the selected region's settings: buttons as high as its fields */}
                    <div className="flex items-end gap-2 px-3 py-2 shrink-0 [&>button]:h-8">
                      <SongStructure songId={selectedSong.ID} />
                      <SongPalette songId={selectedSong.ID} />
                      {!arrangement && (
                        <>
                          <EffectBank songId={selectedSong.ID} />
                          <CurveHelp />
                        </>
                      )}
                      <section aria-label="Region settings" className="flex-1 min-w-0 px-2">
                        <SelectedRegionEditor arrangement={arrangement} />
                      </section>
                      <PluginSlot
                        slot="song"
                        props={{ songId: selectedSong.ID, title: selectedSong.Title ?? "" }}
                      />
                      <ShowFileButtons
                        key={selectedSong.ID}
                        songId={selectedSong.ID}
                        title={selectedSong.Title ?? ""}
                        artist={selectedSong.Artist ?? ""}
                      />
                      {/* with the plugin on it is at the end of "Pick looks" */}
                      {arrangement ? (
                        <ArrangementOkButton songId={selectedSong.ID} />
                      ) : (
                        !feedback && <ApproveButton songId={selectedSong.ID} />
                      )}
                    </div>
                    {/* focusable, so the player's keyboard shortcuts work after picking a song or effect */}
                    <div
                      id={PLAYER_FOCUS_ID}
                      tabIndex={-1}
                      className="flex flex-col flex-1 min-h-0 pr-3 outline-none"
                    >
                      <div className="relative ml-(--gutter) shrink-0">
                        <GutterLabel className="top-0 h-5 leading-5">Bar</GutterLabel>
                        <GutterLabel className="top-5 h-5 leading-5">Regions</GutterLabel>
                        <GutterLabel className="bottom-3.5">Whole song</GutterLabel>
                        <BarRuler />
                        <WavesurferPlayer key={selectedSong.ID} songId={selectedSong.ID} />
                        <LoopBand />
                      </div>
                      {/* only the lanes scroll; the thin scrollbar sits in the right padding so the lanes keep the waveform's width.
                    At least 160 px: in a short window the whole timeline scrolls instead of the lanes vanishing */}
                      <div className="flex-1 min-h-40 pl-(--gutter) -mr-3 overflow-x-hidden overflow-y-auto [scrollbar-width:thin]">
                        {!arrangement && <AutomationLanes />}
                      </div>
                    </div>
                  </section>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center flex-1 gap-3 p-4 rounded-xl bg-card text-sm text-muted-foreground">
                  <LucideMusic className="size-6" />
                  <ol className="flex flex-col gap-1 pl-5 list-decimal">
                    <li>Pick a song from the list to start.</li>
                    <li>
                      New song: check where its regions start and end, then press Arrangement OK.
                    </li>
                    <li>Play it, and select a region to change its effect.</li>
                  </ol>
                </div>
              )}
            </main>
          )}
        </div>
        {settings && <SettingsPage onClose={closeSettings} />}
      </div>
    </div>
  );
}

/** Names a row of the timeline, in the column left of it. */
function GutterLabel({ className, children }: { className: string; children: string }) {
  return (
    <span
      className={cn(
        "absolute right-full w-(--gutter) pl-3 text-xs text-muted-foreground pointer-events-none",
        className
      )}
    >
      {children}
    </span>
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
        <LucideAudioWaveform className="size-7" />
        LEDroom
      </div>
      <EqualizerLoader bars={7} className="h-10 gap-1.5" />
      <div className="text-sm text-muted-foreground">Loading your rekordbox library…</div>
    </div>
  );
}

export default App;
