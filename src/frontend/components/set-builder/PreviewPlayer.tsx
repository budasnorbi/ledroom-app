import { useQuery } from "@tanstack/react-query";
import type { HotCue, LibraryTrack } from "@backend/nest/features/set-builder/set-builder.schemas";
import { LucideHeadphones, LucidePause, LucidePlay, LucideVolume2 } from "lucide-react";
import { FC, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import WaveSurfer from "wavesurfer.js";
import { useSetBuilderStore } from "../../store/set-builder.store";
import { cn } from "../../utils/cn";
import { keepFocus, TRACK_LIST_ATTR } from "../../utils/list-nav";
import { isTypingTarget } from "../../utils/shortcut-target";
import { readThemeColors } from "../../utils/theme";
import { mixOutPoint, transitionSide } from "@backend/nest/features/set-builder/transition-plan";
import { trpc } from "../../utils/trpc";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Slider } from "../ui/slider";
import { Cover, KeyBadge, fmtBpm } from "./TrackBits";

/** rekordbox's default hot cue colours, A … H. */
const CUE_COLORS = [
  "#28e214",
  "#2fa0ff",
  "#ff8a1f",
  "#e83f86",
  "#00e0ff",
  "#ffd400",
  "#a557ff",
  "#ff3d3d"
];

/** The system's default output in the device picker (Radix items need a non-empty value). */
const DEFAULT_OUTPUT = "default";
/** Bars heard before the next track's marker when it is clicked. */
const MARKER_LEAD_IN_BARS = 8;

/** Hot cue B: extended mixes start their real intro there. */
const START_SLOT = 1;

interface OutputDevice {
  deviceId: string;
  label: string;
}

/** Audio outputs (headphones, a second sound card) the preview can play on. */
function useOutputDevices(): OutputDevice[] {
  const [devices, setDevices] = useState<OutputDevice[]>([]);
  useEffect(() => {
    const md = navigator.mediaDevices;
    if (!md?.enumerateDevices) return;
    const load = () =>
      md
        .enumerateDevices()
        .then((list) =>
          setDevices(
            list
              .filter(
                (d) =>
                  d.kind === "audiooutput" &&
                  d.deviceId !== "default" &&
                  d.deviceId !== "communications"
              )
              .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Output ${i + 1}` }))
          )
        )
        .catch(() => setDevices([]));
    void load();
    md.addEventListener?.("devicechange", load);
    return () => md.removeEventListener?.("devicechange", load);
  }, []);
  return devices;
}

/**
 * Pre-listen of the selected track, apart from the LED show's player. A new track
 * starts at hot cue B (extended mixes), keys 1-8 jump to hot cues A-H, Space plays
 * or pauses. Plays on its own output device when one is chosen (headphones).
 */
export const PreviewPlayer: FC<{
  track: LibraryTrack | null;
  /** The track that follows it in the set, named on the "next starts here" marker. */
  next?: LibraryTrack | null;
}> = ({ track, next = null }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  /**
   * The track whose player is ready. Kept per track, not as a flag: a flag still
   * true from the last track let a cached next track start before its player had
   * loaded, and that play request was lost.
   */
  const [readyFor, setReadyFor] = useState<string | null>(null);
  const ready = !!track && readyFor === track.id;
  /** The (track, output) the player is set to: nothing starts before, it would play elsewhere. */
  const [outputFor, setOutputFor] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState<string | null>(null);
  /** The (track, request) the player last started for: each request starts once. */
  const startedFor = useRef<string | null>(null);
  const request = useSetBuilderStore((s) => s.previewRequest);
  const setPreviewPlaying = useSetBuilderStore((s) => s.setPreviewPlaying);
  useEffect(() => {
    setPreviewPlaying(playing);
    return () => setPreviewPlaying(false);
  }, [playing, setPreviewPlaying]);

  const outputDeviceId = useSetBuilderStore((s) => s.outputDeviceId);
  const volume = useSetBuilderStore((s) => s.volume);
  const setPrefs = useSetBuilderStore((s) => s.set);
  const devices = useOutputDevices();

  const cues = useQuery(
    trpc.setsHotCues.queryOptions(
      { id: track?.id ?? "" },
      { enabled: !!track, staleTime: 60_000, refetchOnWindowFocus: false }
    )
  );
  const cueList: HotCue[] = (track && cues.data) || [];

  // rekordbox's own waveform: drawn at once, the song itself is only streamed
  const waveform = useQuery(
    trpc.setsWaveform.queryOptions(
      { id: track?.id ?? "" },
      { enabled: !!track, staleTime: Infinity, refetchOnWindowFocus: false, retry: false }
    )
  );
  const waveformSettled = !!track && !waveform.isLoading;

  // where the next track comes in (on the decoded audio's time): its downbeat at the last hot cue
  const song = useQuery(
    trpc.getSong.queryOptions(
      { ID: track?.id ?? "" },
      // no staleTime: a grid corrected in rekordbox is read again whenever a track is opened
      {
        enabled: !!track,
        refetchOnWindowFocus: false,
        retry: false
      }
    )
  );
  const nextIn = useMemo(() => {
    if (!track?.lengthS || song.isLoading) return null;
    const side = transitionSide(track, song.data ?? null);
    const atS = mixOutPoint(side);
    const beatS = 60 / (side.grid?.find((b) => b.timeS >= atS)?.bpm || track.bpm || 120);
    return {
      timeS: atS - side.delayS,
      leadInS: Math.max(0, atS - side.delayS - MARKER_LEAD_IN_BARS * 4 * beatS),
      fromCue: !!track.mix && track.mix.mixOutS < track.lengthS - 1
    };
  }, [track, song.isLoading, song.data]);

  /**
   * A new player per track. The song file is read whole into memory (a local read
   * takes milliseconds) and played from there; with rekordbox's peaks nothing is
   * decoded, so it starts at once and can jump to any hot cue straight away. Only
   * a track without peaks (no .EXT analysis) falls back to decoding for its waveform.
   * (Streaming with byte ranges broke when the jump to hot cue B came before the
   * data had arrived: "PIPELINE_ERROR_READ".)
   */
  useEffect(() => {
    setReadyFor(null);
    setOutputFor(null); // the new player starts on the default output, also for the same track
    setPlaying(false);
    setDuration(0);
    setError(null);
    startedFor.current = null;
    if (!track || !waveformSettled || !containerRef.current) return;

    const theme = readThemeColors();
    const peaks = waveform.data ?? null;
    const abort = new AbortController();
    const ws = WaveSurfer.create({
      container: containerRef.current,
      waveColor: [theme.waveformTop, theme.waveformBottom],
      progressColor: [theme.waveformProgressTop, theme.waveformProgressBottom],
      cursorColor: theme.playhead,
      cursorWidth: 2,
      barHeight: 0.8,
      height: 72
    });
    wsRef.current = ws;
    const fail = (e: unknown) => {
      if (!abort.signal.aborted) setError(String((e as Error)?.message ?? e));
    };
    const unsubs = [
      ws.on("ready", (d) => {
        setDuration(d);
        setReadyFor(track.id);
      }),
      ws.on("play", () => setPlaying(true)),
      ws.on("pause", () => setPlaying(false)),
      ws.on("finish", () => setPlaying(false)),
      ws.on("error", fail)
    ];
    fetch(track.url, { signal: abort.signal })
      .then((r) => {
        if (!r.ok) throw new Error(`The song file could not be read (${r.status})`);
        return r.blob();
      })
      .then((blob) => {
        if (abort.signal.aborted) return;
        return ws.loadBlob(blob, peaks ? [peaks.peaks] : undefined, peaks?.durationS);
      })
      .catch(fail);
    return () => {
      abort.abort();
      unsubs.forEach((u) => u());
      ws.destroy();
      wsRef.current = null;
    };
  }, [track?.id, waveformSettled]);

  useEffect(() => {
    wsRef.current?.setVolume(volume);
  }, [volume, ready]);

  const outputKey = track ? `${track.id}|${outputDeviceId}` : null;
  /** The chosen output isn't there: nothing plays, the default one may be the PA. */
  const outputMissing = useRef(false);
  const tellMissing = () =>
    toast.error("The preview output is not connected", {
      id: "preview-output",
      description: "Connect it, or pick another one beside the volume."
    });
  useEffect(() => {
    const ws = wsRef.current;
    if (!ws || !ready) return;
    let current = true;
    ws.setSinkId(outputDeviceId).then(
      () => {
        if (!current) return;
        outputMissing.current = false;
        setOutputFor(outputKey);
      },
      () => {
        if (!current) return;
        outputMissing.current = true;
        ws.pause();
        startedFor.current = `${track?.id}:${request}`; // not by itself once it is connected
        tellMissing();
      }
    );
    return () => {
      current = false;
    };
  }, [outputDeviceId, ready, devices]);

  const playPause = () => {
    if (outputMissing.current) tellMissing();
    else void wsRef.current?.playPause();
  };

  const playFrom = useCallback((timeS: number) => {
    const ws = wsRef.current;
    if (!ws || !ws.getDuration()) return;
    if (outputMissing.current) return void tellMissing();
    const at = Math.min(timeS, ws.getDuration() - 0.05);
    ws.setTime(at);
    ws.play().catch(() => {
      // refused while the stream was still opening: once more when it can play
      ws.getMediaElement()?.addEventListener(
        "canplay",
        () => {
          if (wsRef.current !== ws) return; // another track by now
          ws.setTime(at);
          void ws.play().catch(() => undefined);
        },
        { once: true }
      );
    });
  }, []);

  const playCue = useCallback(
    (slot: number) => {
      const cue = cueList.find((c) => c.slot === slot);
      if (cue) playFrom(cue.timeS);
    },
    [cueList, playFrom]
  );

  // start at hot cue B (else A, else the top) once the audio and the cues are in, for
  // a new track and again for every click on the one already loaded
  useEffect(() => {
    const key = track ? `${track.id}:${request}` : null;
    if (!track || !ready || cues.isLoading || startedFor.current === key) return;
    if (outputFor !== outputKey) return;
    startedFor.current = key;
    const start = cueList.find((c) => c.slot === START_SLOT) ?? cueList.find((c) => c.slot === 0);
    playFrom(start?.timeS ?? 0);
  }, [track?.id, request, ready, cues.isLoading, cueList, playFrom, outputFor, outputKey]);

  // 1-8 = hot cues A-H, Space = play / pause
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      // a focused track list (picked with the arrows) is not typing: 1-8 and Space still play
      const inTrackList =
        e.target instanceof HTMLElement && !!e.target.closest(`[${TRACK_LIST_ATTR}]`);
      if (isTypingTarget(e.target) && !inTrackList) return;
      const m = /^(?:Digit|Numpad)([1-8])$/.exec(e.code);
      if (m) {
        e.preventDefault();
        playCue(Number(m[1]) - 1);
      } else if (e.code === "Space") {
        e.preventDefault();
        playPause();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [playCue]);

  return (
    <section aria-label="Pre-listen" className="flex flex-col gap-2 min-w-0">
      {/* too narrow for all of it: volume and output go below, the title stays readable */}
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        <button
          type="button"
          disabled={!ready}
          onMouseDown={keepFocus}
          onClick={playPause}
          className="grid place-items-center size-9 rounded-full bg-primary text-primary-foreground disabled:opacity-40 shrink-0"
          aria-label={playing ? "Pause" : "Play"}
          title="Play / pause (Space)"
        >
          {playing ? <LucidePause className="size-4" /> : <LucidePlay className="size-4" />}
        </button>
        {track ? (
          <>
            <Cover src={track.imageUrl} className="size-9" />
            <div className="flex flex-col min-w-36 flex-1">
              <span className="text-sm font-medium truncate">{track.title}</span>
              <span className="text-xs text-muted-foreground truncate">{track.artist}</span>
            </div>
            <span className="text-xs tabular-nums whitespace-nowrap">{fmtBpm(track.bpm)} BPM</span>
            <KeyBadge camelot={track.camelot} />
            <span className="text-xs tabular-nums" title="Energy">
              E{track.energy ?? "?"}
            </span>
          </>
        ) : (
          <span className="flex-1 min-w-36 text-sm text-muted-foreground">
            Click a track to pre-listen (starts at hot cue B)
          </span>
        )}
        <div className="flex items-center gap-1.5 shrink-0">
          <LucideVolume2 className="size-4 text-muted-foreground" />
          <Slider
            min={0}
            max={1}
            step={0.01}
            value={[volume]}
            onValueChange={([v]) => setPrefs({ volume: v })}
            className="w-20"
            aria-label="Preview volume"
          />
          <Select
            // Radix items can't have an empty value: "" (system default) travels as DEFAULT_OUTPUT
            value={outputDeviceId || DEFAULT_OUTPUT}
            onValueChange={(v) => setPrefs({ outputDeviceId: v === DEFAULT_OUTPUT ? "" : v })}
          >
            <SelectTrigger
              size="sm"
              aria-label="Preview output"
              title="Where the preview plays (e.g. headphones)"
              className="w-44"
            >
              <LucideHeadphones className="text-muted-foreground" />
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              <SelectItem value={DEFAULT_OUTPUT}>Default output</SelectItem>
              {devices.map((d) => (
                <SelectItem key={d.deviceId} value={d.deviceId}>
                  {d.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="relative">
        <div ref={containerRef} className={cn("min-h-[72px]", !track && "opacity-0")} />
        {/*
          Hot cue markers on top of the waveform (WaveSurfer stacks its own layers, so the
          overlay needs a z-index). It fills the width, so time maps straight to %. Only the
          flags take clicks: the lines let clicks through to seek in the waveform.
        */}
        {ready && duration > 0 && (
          <div className="pointer-events-none absolute inset-0 z-10" data-testid="cue-markers">
            {cueList.map((c) => (
              <div
                key={c.slot}
                className="absolute inset-y-0 flex flex-col items-start"
                style={{ left: `${(c.timeS / duration) * 100}%` }}
              >
                <button
                  type="button"
                  onMouseDown={keepFocus}
                  onClick={() => playCue(c.slot)}
                  title={`Hot cue ${c.label} (key ${c.slot + 1})${c.comment ? ` — ${c.comment}` : ""}`}
                  aria-label={`Hot cue ${c.label}${c.comment ? ` ${c.comment}` : ""}`}
                  className="pointer-events-auto flex max-w-28 items-center gap-1 rounded-sm px-1 text-[10px] font-bold leading-4 text-black shadow-sm shadow-black/40 cursor-pointer"
                  style={{ background: CUE_COLORS[c.slot] }}
                >
                  {c.label}
                  {c.comment && <span className="truncate font-medium">{c.comment}</span>}
                </button>
                {/* a dark edge keeps the line visible over the waveform's own colour */}
                <span
                  className="w-0.5 flex-1"
                  style={{
                    background: CUE_COLORS[c.slot],
                    boxShadow: "0 0 0 1px rgb(0 0 0 / 0.45)"
                  }}
                />
              </div>
            ))}
          </div>
        )}
        {/* where the next track starts: a flag at the bottom (hot cue flags are on top) */}
        {ready && duration > 0 && nextIn && nextIn.timeS < duration && (
          <div className="pointer-events-none absolute inset-0 z-10" data-testid="next-marker">
            <div
              // mostly near the song's end: there the flag points back, or the card cuts it off
              className={cn(
                "absolute inset-y-0 flex flex-col",
                nextIn.timeS > duration / 2 ? "items-end" : "items-start"
              )}
              style={
                nextIn.timeS > duration / 2
                  ? { right: `${(1 - nextIn.timeS / duration) * 100}%` }
                  : { left: `${(nextIn.timeS / duration) * 100}%` }
              }
            >
              <span
                className="w-0 flex-1 border-l-2 border-dashed border-foreground"
                style={{ filter: "drop-shadow(0 0 1px rgb(0 0 0 / 0.6))" }}
              />
              <button
                type="button"
                onMouseDown={keepFocus}
                onClick={() => playFrom(nextIn.leadInS)}
                aria-label={`Next track starts here${next ? `: ${next.title}` : ""}`}
                title={
                  `${next ? `“${next.title}”` : "The next track"} starts here: the downbeat of ` +
                  (nextIn.fromCue ? "the last hot cue" : "32 beats before the end (no outro cue)") +
                  `. Click to hear the ${MARKER_LEAD_IN_BARS} bars up to it.`
                }
                className="pointer-events-auto flex max-w-40 items-center gap-1 rounded-sm bg-foreground px-1 text-[10px] font-bold leading-4 text-background shadow-sm shadow-black/40 cursor-pointer"
              >
                NEXT ▶{next && <span className="truncate font-medium">{next.title}</span>}
              </button>
            </div>
          </div>
        )}
        {track && !ready && !error && (
          <div className="absolute inset-0 grid place-items-center text-xs text-muted-foreground">
            Loading audio…
          </div>
        )}
        {error && (
          <div className="absolute inset-0 grid place-items-center text-xs text-destructive">
            {error}
          </div>
        )}
      </div>

      <div className="flex gap-1">
        {Array.from({ length: 8 }, (_, slot) => {
          const cue = cueList.find((c) => c.slot === slot);
          return (
            <button
              key={slot}
              type="button"
              disabled={!cue || !ready}
              onMouseDown={keepFocus}
              onClick={() => playCue(slot)}
              className="flex-1 h-7 rounded text-xs font-semibold border disabled:opacity-30"
              style={cue ? { borderColor: CUE_COLORS[slot], color: CUE_COLORS[slot] } : undefined}
              title={cue ? `Play from hot cue ${cue.label} (key ${slot + 1})` : "No hot cue"}
            >
              {slot + 1} · {"ABCDEFGH"[slot]}
            </button>
          );
        })}
      </div>
    </section>
  );
};
