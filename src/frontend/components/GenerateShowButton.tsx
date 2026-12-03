import { useQuery } from "@tanstack/react-query";
import { queryClient, trpc, trpcClient } from "@render/utils/trpc";
import { LucideChevronDown, LucideWandSparkles } from "lucide-react";
import { FC, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type WaveSurfer from "wavesurfer.js";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { coverColors } from "../utils/cover-colors";
import { draftShow } from "../utils/draft-show";
import { dressFromBank } from "../utils/effect-bank";
import { regionKind } from "../utils/learned-taste";
import { focusPlayer } from "../utils/player-focus";
import { makeShow } from "../utils/make-show";
import { replaceRegions } from "../utils/region-history";
import { songPair } from "../utils/show-generator";
import { useSongStructure } from "../utils/use-song-structure";
import { useSectionMarking } from "./SectionMarks";
import { Button } from "./ui/button";
import { Spinner } from "./ui/spinner";

/** How often the strip's effect list is asked for again while the strip doesn't answer (ms). */
const CATALOG_RETRY_MS = 5000;

/**
 * Replaces the song's regions with a generated show. By default a draft: one
 * Solid region per phrase (draft-show.ts), for the user to set the looks and the
 * AI to refine. The menu offers the full show (structure detected from the audio
 * + the AudioMuse-AI export, see show-generator.ts): with a local LLM set up
 * (.env), it picks the song's colors and section looks; the rules take over when
 * it is unavailable or answers badly. One undo step brings the old regions back.
 */
export const GenerateShowButton: FC<{ songId: string }> = ({ songId }) => {
  const song = useQuery(trpc.getSong.queryOptions({ ID: songId }));
  const devices = useQuery(trpc.wledListDevices.queryOptions());
  const deviceId = devices.data?.[0]?.id ?? "";
  const catalog = useQuery(
    trpc.wledGetCatalog.queryOptions(
      { deviceId },
      {
        enabled: !!deviceId,
        staleTime: Infinity,
        retry: false,
        // a strip that was rebooting when the song opened (or is off, an offline copy of
        // its effect list in use): ask again until it answers
        refetchInterval: (query) =>
          query.state.status === "error" || query.state.data?.offline ? CATALOG_RETRY_MS : false
      }
    )
  );
  const analysis = useQuery(
    trpc.songAnalysis.queryOptions(
      { title: song.data?.Title ?? "", lengthS: song.data?.Length ?? 0 },
      { enabled: !!song.data?.Title, staleTime: Infinity }
    )
  );
  // health of the local AI: shown on the button, checked again on every click
  const directorAvailable = useQuery(
    trpc.showDirectorAvailable.queryOptions(undefined, {
      staleTime: 30_000
    })
  );
  // the effect bank: its looks can dress a draft
  const bank = useQuery(trpc.looks.queryOptions());
  const marking = useSectionMarking(songId);
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!menu) return;
    const close = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(false);
    };
    // capture: the menu closes before the player's own Escape (clear selection) sees the key
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setMenu(false);
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [menu]);

  const structure = useSongStructure(songId);

  const generate = async (mode: "draft" | "bank" | "full") => {
    setMenu(false);
    const { ws, bpm } = useWavesurferStore.getState();
    if (!song.data || !catalog.data || !ws || !bpm || !structure) return;
    const made =
      mode === "full"
        ? await fullShow(ws, bpm)
        : await draft(ws.getDuration() * 1000, mode === "bank");
    if (!made) return;
    if (!made.regions.length) {
      toast("No beat grid for this song: nothing to generate.");
      return;
    }
    replaceRegions(Object.fromEntries(made.regions.map((r) => [r.id, r])));
    // a new show waits for review again
    const settings = queryClient.getQueryData(trpc.songSettings.queryKey({ songId }));
    if (settings?.review || settings?.counted)
      void trpcClient.updateSongSettings
        .mutate({ songId, review: null, counted: false })
        .then(() => queryClient.invalidateQueries(trpc.songSettings.queryFilter({ songId })));
    // keys back on the player, so Ctrl+Z works right away
    focusPlayer();
    toast(
      `Generated ${made.regions.length} regions with ${made.source}. Ctrl+Z brings the old ones back.`,
      { description: made.reason, duration: made.reason ? 10_000 : undefined }
    );
  };

  /** The draft: one Solid region per phrase in the song's colors (draft-show.ts). */
  const draft = async (durationMs: number, fromBank = false) => {
    if (!song.data || !catalog.data || !structure) return null;
    const settings = await queryClient
      .fetchQuery(trpc.songSettings.queryOptions({ songId }))
      .catch(() => null);
    const cover = await coverColors(
      queryClient.getQueryData(trpc.getSongsList.queryKey())?.find((s) => s.ID === songId)
        ?.ImagePath
    );
    const pair = songPair(songId, analysis.data ?? null, cover, settings?.palette);
    const regions = draftShow({
      songId,
      deviceId,
      durationMs,
      beatMs: song.data.beatGrid.beats.map((b) => b.offsetMs - song.data.encoderDelayMs),
      structure,
      marks: useWavesurferStore.getState().sectionMarks,
      effects: catalog.data.effects,
      fxdata: catalog.data.fxdata,
      color: pair[0]
    });
    if (!fromBank)
      return { regions, source: "phrases, all Solid (set the looks, then AI refine)", reason: "" };
    // every phrase in a look saved for its music, in this song's colors (effect-bank.ts)
    const beatMs = song.data.beatGrid.beats.map((b) => b.offsetMs - song.data.encoderDelayMs);
    const store = useWavesurferStore.getState();
    const dressed = dressFromBank(
      regions,
      bank.data ?? [],
      (region) => regionKind(region, structure, beatMs),
      {
        effects: new Map([[deviceId, catalog.data.effects]]),
        palette: pair,
        grid: { bpm: store.bpm, beatTimesMs: store.beatTimesMs, firstBarMs: store.barTimesMs[0] }
      }
    );
    return {
      regions: dressed.regions,
      source: `phrases, ${dressed.dressed} of ${regions.length} in looks from your effect bank`,
      reason:
        dressed.dressed < regions.length
          ? "Phrases whose music (calm, build, drop) has no saved look stay Solid."
          : ""
    };
  };

  /** The full show: the rules' looks, or the local AI's when it is up (make-show.ts). */
  const fullShow = async (ws: WaveSurfer, bpm: number) => {
    if (!song.data || !catalog.data || !structure) return null;
    return makeShow({
      songId,
      song: song.data,
      structure,
      catalog: catalog.data,
      deviceId,
      durationMs: ws.getDuration() * 1000,
      bpm,
      analysis: analysis.data ?? null,
      useAi: true,
      onThinking: setBusy,
      // the song may have changed while the model was thinking
      cancelled: () => useWavesurferStore.getState().ws !== ws
    });
  };

  // why the button can't generate yet (shown as its tooltip)
  const waiting = !song.data
    ? "Loading the song…"
    : !deviceId
      ? "Add a strip on the Stage first"
      : !catalog.data
        ? catalog.isError
          ? "Waiting for the strip's effect list (strip unreachable, retrying)"
          : "Loading the strip's effect list…"
        : !structure
          ? "Analysing the song's audio…"
          : analysis.isLoading
            ? "Looking up the song's AudioMuse data…"
            : null;
  const ready = !waiting && !busy;
  return (
    <span className="relative flex" ref={menuRef}>
      {/* the tooltip sits on a wrapper: a disabled button gets no hover events */}
      <span
        title={waiting ?? "Replace this song's regions with a draft: one Solid region per phrase"}
      >
        <Button
          variant="outline"
          size="sm"
          className="rounded-r-none"
          disabled={!ready}
          onClick={() => void generate("draft")}
        >
          {busy ? <Spinner className="size-3.5" /> : <LucideWandSparkles />}
          {busy ? "AI thinking…" : "Generate"}
        </Button>
      </span>
      <Button
        variant="outline"
        size="sm"
        className="px-1 border-l-0 rounded-l-none"
        disabled={!ready}
        onClick={() => setMenu(!menu)}
        aria-label="More ways to generate"
        aria-expanded={menu}
      >
        <LucideChevronDown />
      </Button>
      {menu && (
        <div className="absolute right-0 z-50 p-1 mt-1 text-xs border rounded-lg shadow-lg top-full w-60 bg-popover text-popover-foreground">
          {!!bank.data?.length && (
            <button
              type="button"
              className="w-full px-2 py-1.5 text-left rounded hover:bg-accent"
              onClick={() => void generate("bank")}
            >
              Draft from my effect bank
              <span className="block text-muted-foreground">
                Every phrase in a look you saved for its music (calm, build, drop)
              </span>
            </button>
          )}
          <button
            type="button"
            className="w-full px-2 py-1.5 text-left rounded hover:bg-accent"
            onClick={() => void generate("full")}
          >
            Full show
            <span className="block text-muted-foreground">
              {directorAvailable.data
                ? "Looks chosen by the local AI (minutes)"
                : "Looks chosen by the rules"}
            </span>
          </button>
          {marking.ready && (
            <button
              type="button"
              className="w-full px-2 py-1.5 text-left rounded hover:bg-accent"
              onClick={() => {
                marking.toggle();
                setMenu(false);
              }}
            >
              {marking.on ? "Stop marking sections" : "Mark sections"}
              <span className="block text-muted-foreground">
                Tap where sections really start: drafts cut there, and the detection is scored
              </span>
            </button>
          )}
        </div>
      )}
    </span>
  );
};
