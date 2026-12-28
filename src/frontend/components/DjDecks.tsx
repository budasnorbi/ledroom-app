import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, trpc, trpcClient } from "@render/utils/trpc";
import { LucideDisc3, LucidePause, LucidePlay } from "lucide-react";
import { FC, useEffect, useMemo, useRef, useState } from "react";
import { deckTimeMs, useDjStore } from "../store/dj.store";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { cn } from "../utils/cn";

/** Deck time as m:ss.t */
const clock = (ms: number) => {
  const tenths = Math.max(0, Math.floor(ms / 100));
  const s = Math.floor(tenths / 10);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}.${tenths % 10}`;
};

/**
 * DJ mode switch and live readout of the two rekordbox decks. In DJ mode the
 * strips follow both decks (each deck's song plays its regions, mixed by the
 * channel faders) instead of the in-app player. Also feeds the DJ store with the
 * deck updates the backend pushes.
 */
export const DjDecks: FC = () => {
  // on/off and the first deck state; afterwards the backend pushes deck updates
  const state = useQuery(trpc.djState.queryOptions());
  const setEnabled = useMutation(
    trpc.djSetEnabled.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries(trpc.djState.queryFilter())
    })
  );
  const live = useDjStore((s) => s.decks);
  const enabled = useDjStore((s) => s.enabled);
  const counts = useQuery(trpc.ledRegionCounts.queryOptions(undefined, { enabled }));

  // optional: after a hot reload the preload may still be the one from before this channel
  useEffect(() => window.electron.onDjDecks?.((s) => useDjStore.getState().setDecks(s)), []);
  useEffect(() => {
    if (!state.data) return;
    const dj = useDjStore.getState();
    dj.setEnabled(state.data.enabled);
    // the first readout before any push arrives
    if (!dj.decks) {
      dj.setDecks({ ...state.data, decks: state.data.decks.map((d) => d && { ...d, rate: 1 }) });
    }
  }, [state.data]);

  // Deck times move on every frame (written straight into the labels, so React
  // doesn't re-render 60 times a second); the pushes only correct them.
  const timeLabels = useRef<(HTMLSpanElement | null)[]>([]);
  useEffect(() => {
    let frame = 0;
    const draw = () => {
      frame = requestAnimationFrame(draw);
      timeLabels.current.forEach((label, i) => {
        const t = deckTimeMs(i);
        if (label && t !== null) label.textContent = clock(t);
      });
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, []);
  const songs = useQuery(
    trpc.getSongsList.queryOptions(undefined, {
      staleTime: Infinity,
      refetchOnWindowFocus: false
    })
  );
  const titles = useMemo(
    () => new Map((songs.data ?? []).map((s) => [s.ID, s.Title ?? ""])),
    [songs.data]
  );

  // a track added to rekordbox since the list was read, a show made since the counts were
  const loaded = (live?.decks ?? []).flatMap((d) => (d?.songId ? [d.songId] : []));
  const loadedKey = loaded.join();
  const lookedFor = useRef(new Set<string>());
  useEffect(() => {
    if (!enabled || !loadedKey) return;
    void queryClient.invalidateQueries(trpc.ledRegionCounts.queryFilter());
    if (!songs.data) return;
    const unknown = loaded.filter((id) => !titles.has(id) && !lookedFor.current.has(id));
    unknown.forEach((id) => lookedFor.current.add(id));
    if (unknown.length) void queryClient.invalidateQueries(trpc.getSongsList.queryFilter());
  }, [enabled, loadedKey, !songs.data]);
  useEffect(
    () =>
      window.electron.onShowGenerated?.(
        () => void queryClient.invalidateQueries(trpc.ledRegionCounts.queryFilter())
      ),
    []
  );

  const connected = live?.connected ?? false;

  const toggle = () => {
    const ws = useWavesurferStore.getState().ws;
    setEnabled.mutate(
      { enabled: !enabled },
      {
        onSuccess: (on) => {
          useDjStore.getState().setEnabled(on);
          // back from DJ mode while the app's audio plays: its show resumes
          if (!on && ws?.isPlaying())
            trpcClient.ledPlay.mutate({ fromMs: ws.getCurrentTime() * 1000 });
        }
      }
    );
  };

  return (
    <>
      <button
        type="button"
        onClick={toggle}
        aria-pressed={enabled}
        title={
          connected
            ? "DJ mode: the strips follow both rekordbox decks, mixed by the channel faders"
            : "rekordbox is not running (or this version is not supported)"
        }
        className={cn(
          "inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md border text-xs cursor-pointer shrink-0",
          enabled ? "bg-primary text-primary-foreground border-primary" : "hover:bg-muted"
        )}
      >
        <LucideDisc3
          className={cn("size-3.5", enabled && connected && "animate-spin [animation-duration:3s]")}
        />
        DJ mode
      </button>
      {enabled && !connected && (
        <span className="text-xs text-muted-foreground">waiting for rekordbox…</span>
      )}
      {/* a row of their own under the top bar: beside its buttons they pushed them out of the window */}
      {enabled && connected && (
        <div className="flex items-center justify-end order-last min-w-0 gap-2 text-xs basis-full">
          {live?.decks.map((d, i) => (
            <div
              key={i}
              className="flex items-center min-w-0 gap-1.5 px-2 py-0.5 rounded-md bg-muted/60"
              title={d?.songId ? titles.get(d.songId) : "no track"}
            >
              <span className="font-semibold">{i + 1}</span>
              {d?.playing ? (
                <LucidePlay className="size-3" />
              ) : (
                <LucidePause className="size-3 opacity-60" />
              )}
              <span className="truncate max-w-32">
                {d?.songId ? (titles.get(d.songId) ?? d.songId) : "—"}
              </span>
              {d && (
                <span
                  ref={(el) => {
                    timeLabels.current[i] = el;
                  }}
                  className="tabular-nums text-muted-foreground"
                >
                  {clock(d.timeMs)}
                </span>
              )}
              {d && <span className="tabular-nums text-muted-foreground">{d.bpm.toFixed(1)}</span>}
              {d?.songId && counts.data && !counts.data[d.songId] && (
                <GenericLook songId={d.songId} />
              )}
              {/* channel fader */}
              <span
                className="relative w-1.5 h-4 overflow-hidden rounded-sm bg-background"
                title="channel fader"
              >
                <span
                  className="absolute inset-x-0 bottom-0 bg-primary"
                  style={{ height: `${(d?.fader ?? 0) * 100}%` }}
                />
              </span>
              <CfxTest deck={i} />
            </div>
          ))}
        </div>
      )}
    </>
  );
};

/** Marks a deck whose song has no show; why, when pointed at. */
const GenericLook: FC<{ songId: string }> = ({ songId }) => {
  const why = useQuery(trpc.noShowReason.queryOptions({ songId }, { refetchInterval: 10_000 }));
  return (
    <span
      className="text-warning"
      title={`No show: a generic look plays (calm pulse, drop when the bass comes back).${why.data ? ` ${why.data.text}` : ""}`}
    >
      generic
    </span>
  );
};

/**
 * A stand-in for a deck's CFX knob until rekordbox reports it: left darkens the
 * deck's lights, right washes them to white; double-click goes back to the center.
 */
const CfxTest: FC<{ deck: number }> = ({ deck }) => {
  const set = useMutation(trpc.djSetCfxTest.mutationOptions());
  const [value, setValue] = useState(0);
  const now = useRef(0);
  // the slider goes away (rekordbox closed): the knob counts again
  useEffect(
    () => () => {
      if (now.current !== 0) trpcClient.djSetCfxTest.mutate({ deck, value: null });
    },
    [deck]
  );
  const change = (v: number) => {
    now.current = v;
    setValue(v);
    set.mutate({ deck, value: v === 0 ? null : v });
  };
  return (
    <input
      type="range"
      min={-1}
      max={1}
      step={0.05}
      value={value}
      aria-label={`Deck ${deck + 1} CFX (test)`}
      title="CFX (test): left darkens this deck's lights, right washes them to white. Double-click: center."
      className="w-14 h-3 accent-primary"
      onChange={(e) => change(Number(e.target.value))}
      onDoubleClick={() => change(0)}
    />
  );
};
