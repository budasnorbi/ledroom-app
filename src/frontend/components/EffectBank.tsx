import { useQuery, useMutation } from "@tanstack/react-query";
import type { Region as LedRegion, Rgb } from "@backend/nest/features/led/led.types";
import {
  applyLook,
  LOOK_KINDS,
  lookFromRegion,
  lookPalette,
  MAX_LOOKS,
  orderedLooks,
  type SavedLook
} from "@backend/nest/features/led/look-library";
import type { SongGrid } from "@backend/nest/features/led/region-links";
import { queryClient, trpc, trpcClient } from "@render/utils/trpc";
import { LucideLibrary, LucidePlus, LucideX } from "lucide-react";
import { FC, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { cn } from "../utils/cn";
import {
  applyLookTo,
  bankPalette,
  freeLookName,
  lookTargets,
  shortEffect
} from "../utils/effect-bank";
import { previewFrame } from "../utils/effect-preview";
import { regionKind } from "../utils/learned-taste";
import { focusPlayer } from "../utils/player-focus";
import { showColors } from "../utils/recolor";
import { isTypingTarget } from "../utils/shortcut-target";
import { useSongColors } from "../utils/use-song-main-color";
import { cachedSongStructure } from "../utils/use-song-structure";
import { previewAnchor } from "../utils/preview-anchor";
import { Button } from "./ui/button";
import { NativeSelect } from "./ui/native-select";

type Kind = SavedLook["kind"];
const KIND_LABELS: Record<string, string> = {
  drop: "Drop",
  build: "Build",
  calm: "Calm",
  any: "Any music"
};
const kindKey = (kind: Kind) => kind ?? "any";

/** The loaded song's beat grid, as looks are fitted to it. */
const songGrid = (): SongGrid => {
  const { bpm, beatTimesMs, barTimesMs } = useWavesurferStore.getState();
  return { bpm, beatTimesMs, firstBarMs: barTimesMs[0] };
};

/**
 * The effect bank: looks saved from regions (effect, settings, curves, fades,
 * pump), put on the selected regions with a click or the number keys 1–9. A look
 * takes the song's colors, stretches its curves to the region and lines its
 * cycles up with the bars (look-library.ts), so a look made once works in every
 * song. One undo step per use.
 */
export const EffectBank: FC<{ songId: string }> = ({ songId }) => {
  const looks = useQuery(trpc.looks.queryOptions());
  const save = useMutation(trpc.saveLooks.mutationOptions());
  const songColors = useSongColors(songId);
  const selected = useWavesurferStore((s) =>
    s.selectedRegion ? s.ledRegions[s.selectedRegion.id] : undefined
  );
  const selectedCount = useWavesurferStore((s) => s.selectedIds.length);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<Kind>(null);
  const panel = useRef<HTMLDivElement>(null);

  const list = useMemo(() => orderedLooks(looks.data ?? []), [looks.data]);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!panel.current?.contains(e.target as Node)) setOpen(false);
    };
    // capture: the bank closes before the player's own Escape (clear selection) sees the key
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", escape, true);
    };
  }, [open]);

  /** The music under a region (null: not known). */
  const kindOf = (region: LedRegion): Kind => {
    const structure = cachedSongStructure(songId);
    const beatMs = useWavesurferStore.getState().songEnergy?.beatMs;
    return structure && beatMs ? regionKind(region, structure, beatMs) : null;
  };

  // the save form starts from the selected region: its effect's name, the music under it
  const selectedCatalog = useQuery(
    trpc.wledGetCatalog.queryOptions(
      { deviceId: selected?.deviceId ?? "" },
      { enabled: open && !!selected?.deviceId, staleTime: Infinity, retry: false }
    )
  );
  const selectedEffect = selected && selectedCatalog.data?.effects[selected.effect.fx];
  // before paint: the box appears with the name in it, so typing can't land before the name does
  useLayoutEffect(() => {
    if (!open || !selected) return;
    setKind(kindOf(selected));
    setName(selectedEffect ? freeLookName(looks.data ?? [], shortEffect(selectedEffect)) : "");
  }, [open, selected?.id, selectedEffect]);

  const store = (next: SavedLook[]) => {
    queryClient.setQueryData(trpc.looks.queryKey(undefined), next);
    save.mutate(next, {
      onError: (error) => {
        toast.error(`The effect bank could not be saved: ${error.message}`);
        void queryClient.invalidateQueries(trpc.looks.queryFilter());
      }
    });
  };

  const saveLook = () => {
    if (!selected || !selectedEffect || !name.trim()) return;
    const all = looks.data ?? [];
    if (all.length >= MAX_LOOKS) {
      toast.error(`The effect bank is full (${MAX_LOOKS} looks). Delete one first.`);
      return;
    }
    const regions = Object.values(useWavesurferStore.getState().ledRegions);
    const look = lookFromRegion(
      selected,
      { id: crypto.randomUUID(), name: name.trim(), kind, effectName: selectedEffect },
      lookPalette(selected.effect, selected.automation, [showColors(regions), songColors])
    );
    store([...all, look]);
    setName(freeLookName([...all, look], shortEffect(selectedEffect)));
    toast(`Saved "${look.name}" to the effect bank`);
  };

  const use = async (look: SavedLook) => {
    const state = useWavesurferStore.getState();
    const targets = lookTargets(state.ledRegions, state.selectedIds);
    if (!targets.length) {
      toast("Select the regions to put the look on first.");
      return;
    }
    // each strip's effect list: the look finds its effect by name
    const effects = new Map<string, readonly string[]>();
    await Promise.all(
      [...new Set(targets.map((r) => r.deviceId).filter(Boolean))].map((deviceId) =>
        queryClient
          .fetchQuery(trpc.wledGetCatalog.queryOptions({ deviceId }, { staleTime: Infinity }))
          .then((catalog) => effects.set(deviceId, catalog.effects))
          .catch(() => undefined)
      )
    );
    // the regions as they are now (the effect lists took a moment)
    const now = useWavesurferStore.getState();
    const current = targets
      .map((r) => now.ledRegions[r.id])
      .filter((r): r is LedRegion => !!r && !r.parentId);
    const { changed, missing } = applyLookTo(look, current, {
      effects,
      palette: bankPalette(Object.values(now.ledRegions), songColors),
      grid: songGrid()
    });
    if (!changed.length) {
      toast.error(`The strip has no effect "${look.effectName}": the look can't be used here.`);
      return;
    }
    // what the app learns from swapped effects (learned-taste.ts)
    const edits = changed.flatMap((next) => {
      const from = effects.get(next.deviceId)?.[now.ledRegions[next.id].effect.fx];
      const music = kindOf(next);
      return music && from && from !== look.effectName
        ? [
            { kind: music, as: "replaced" as const, effect: from },
            { kind: music, as: "chosen" as const, effect: look.effectName }
          ]
        : [];
    });
    if (edits.length) void trpcClient.recordEdits.mutate(edits).catch(() => undefined);

    // one change of the store: one undo step
    now.setLedRegions({ ...now.ledRegions, ...Object.fromEntries(changed.map((r) => [r.id, r])) });
    for (const region of changed)
      trpcClient.ledUpsertRegion.mutate(region).catch((error) => console.error(error));
    // the selected region shows its new look right away (paused, live preview on)
    const shown = changed.find((r) => r.id === now.selectedRegion?.id) ?? changed[0];
    if (now.livePreview && shown.deviceId && !now.ws?.isPlaying()) {
      trpcClient.wledPreview
        .mutate({
          deviceId: shown.deviceId,
          segId: shown.segId,
          effect: shown.effect,
          anchor: previewAnchor(shown),
          automation: shown.automation,
          allStrips: shown.allStrips,
          layer: shown.layer,
          allSegments: shown.allSegments
        })
        .catch((error) => console.error(error));
    }
    focusPlayer();
    toast(
      `"${look.name}" on ${changed.length} region${changed.length === 1 ? "" : "s"}` +
        (missing ? ` (${missing} skipped: their strip lacks the effect)` : "") +
        ". Ctrl+Z undoes it."
    );
  };

  // 1–9: the bank's first nine looks on the selected regions (not while marking
  // sections, where the number keys set the marks)
  const latest = useRef({ list, use });
  latest.current = { list, use };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      const digit = /^Digit([1-9])$/.exec(e.code)?.[1];
      if (!digit) return;
      const state = useWavesurferStore.getState();
      if (state.sectionMarks || !state.selectedIds.length) return;
      const look = latest.current.list[Number(digit) - 1];
      if (!look) return;
      e.preventDefault();
      void latest.current.use(look);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const palette = bankPalette([], songColors);
  const targetCount = selectedCount;

  return (
    <div className="relative" ref={panel}>
      <Button
        variant="outline"
        size="sm"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        title="Effect bank: looks you saved, to put on the selected regions (keys 1–9)"
      >
        <LucideLibrary /> Bank
        {list.length > 0 && <span className="text-muted-foreground">{list.length}</span>}
      </Button>
      {open && (
        <div
          role="dialog"
          aria-label="Effect bank"
          className="absolute right-0 z-50 flex flex-col gap-3 p-3 mt-1 text-xs border rounded-lg shadow-lg w-96 bg-popover text-popover-foreground"
        >
          {/* save the selected region's look */}
          <div className="flex flex-col gap-1.5">
            <span className="font-medium">Save the selected region&apos;s look</span>
            {selected && selectedEffect ? (
              <div className="flex items-center gap-1.5">
                <input
                  aria-label="Look name"
                  placeholder="Name"
                  maxLength={60}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && saveLook()}
                  className="flex-1 h-7 min-w-0 px-2 border rounded-md border-input bg-background outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
                <NativeSelect
                  aria-label="Made for"
                  title="The music the look is for: Generate's bank draft uses it there"
                  className="w-24"
                  value={kindKey(kind)}
                  onChange={(e) =>
                    setKind(e.target.value === "any" ? null : (e.target.value as Kind))
                  }
                >
                  {LOOK_KINDS.map((k) => (
                    <option key={kindKey(k)} value={kindKey(k)}>
                      {KIND_LABELS[kindKey(k)]}
                    </option>
                  ))}
                </NativeSelect>
                <Button size="sm" disabled={!name.trim()} onClick={saveLook}>
                  <LucidePlus /> Save
                </Button>
              </div>
            ) : (
              <span className="text-muted-foreground">
                {selected
                  ? "Waiting for the strip's effect list…"
                  : "Select a region to save its look."}
              </span>
            )}
          </div>

          {/* the saved looks */}
          <div className="flex flex-col gap-1.5">
            <span className="font-medium">
              {targetCount
                ? `Put a look on the ${targetCount} selected region${targetCount === 1 ? "" : "s"}`
                : "Saved looks (select regions to use one)"}
            </span>
            {looks.isLoading ? (
              <span className="text-muted-foreground">Loading…</span>
            ) : list.length ? (
              <ul className="flex flex-col overflow-y-auto max-h-80" role="list">
                {LOOK_KINDS.map((k) => {
                  const group = list.filter((l) => (l.kind ?? null) === k);
                  if (!group.length) return null;
                  return (
                    <li key={kindKey(k)}>
                      <div className="pt-1 pb-0.5 text-[10px] font-semibold tracking-wider uppercase text-muted-foreground">
                        {KIND_LABELS[kindKey(k)]}
                      </div>
                      <ul role="list">
                        {group.map((look) => {
                          const key = list.indexOf(look) + 1;
                          return (
                            <li key={look.id} className="flex items-center gap-1 group">
                              <button
                                type="button"
                                className="flex items-center flex-1 min-w-0 gap-2 px-1.5 py-1 text-left rounded cursor-pointer hover:bg-accent disabled:opacity-50 disabled:cursor-default"
                                disabled={!targetCount}
                                title={
                                  targetCount
                                    ? `Put "${look.name}" on the selected regions`
                                    : "Select regions first"
                                }
                                onClick={() => void use(look)}
                              >
                                <kbd
                                  className={cn(
                                    "w-4 text-center rounded border text-[10px] shrink-0",
                                    key > 9 && "invisible"
                                  )}
                                >
                                  {key <= 9 ? key : ""}
                                </kbd>
                                <span className="flex flex-col min-w-0">
                                  <span className="truncate">{look.name}</span>
                                  <span className="truncate text-muted-foreground">
                                    {shortEffect(look.effectName)}
                                    {look.automation && Object.keys(look.automation).length
                                      ? " · curves"
                                      : ""}
                                  </span>
                                </span>
                                <LookStrip look={look} palette={palette} />
                              </button>
                              <button
                                type="button"
                                className="p-1 rounded opacity-60 hover:opacity-100 hover:bg-accent"
                                aria-label={`Delete ${look.name}`}
                                title="Delete this look (regions that use it keep theirs)"
                                onClick={() =>
                                  store((looks.data ?? []).filter((l) => l.id !== look.id))
                                }
                              >
                                <LucideX className="size-3" />
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <span className="text-muted-foreground">
                Nothing saved yet. Set a region&apos;s look once, save it here, and use it in any
                song: it takes that song&apos;s colors and fits the region&apos;s length.
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

/** Pixels drawn per strip, and their size (css px). */
const PIXELS = 48;
const PIXEL_PX = 2;
/** Tempo of the strips when no song is loaded, and how much slower than real they run. */
const DEFAULT_BPM = 128;
const SLOWDOWN = 1.5;

/** The preview's stand-in region: 16 beats long, so curves and fades have room. */
const PREVIEW_BEATS = 16;

/**
 * A look as a small animated strip, in the colors it would take in this song
 * (its own settings; curves and fades left out). Nothing for effects the app
 * can't draw.
 */
const LookStrip: FC<{ look: SavedLook; palette: [Rgb, Rgb] | null }> = ({ look, palette }) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  const effect = useMemo(() => {
    const beatMs = 60000 / DEFAULT_BPM;
    const region: LedRegion = {
      id: "preview",
      songId: "",
      label: "preview",
      startMs: 0,
      endMs: PREVIEW_BEATS * beatMs,
      deviceId: "",
      segId: 0,
      effect: look.effect
    };
    return (
      applyLook(look, region, {
        effects: [look.effectName],
        palette,
        grid: { bpm: DEFAULT_BPM, beatTimesMs: [] }
      })?.effect ?? look.effect
    );
  }, [look, palette]);
  const drawable = previewFrame(look.effectName, effect, 1, 0, true) !== null;

  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx || !drawable) return;
    const image = ctx.createImageData(PIXELS, 1);
    let lastCycle = -1;
    let frame = 0;
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      const bpm = useWavesurferStore.getState().bpm ?? DEFAULT_BPM;
      const pos = now / ((60000 / bpm) * (effect.period ?? 1) * SLOWDOWN);
      const rgb = previewFrame(look.effectName, effect, PIXELS, pos, Math.floor(pos) !== lastCycle);
      lastCycle = Math.floor(pos);
      if (!rgb) return;
      for (let i = 0; i < PIXELS; i++)
        image.data.set([rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2], 255], i * 4);
      ctx.putImageData(image, 0, 0);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [look.effectName, effect, drawable]);

  if (!drawable) return null;
  return (
    <canvas
      ref={canvas}
      width={PIXELS}
      height={1}
      aria-hidden
      className="ml-auto shrink-0 rounded-sm bg-black [image-rendering:pixelated]"
      style={{ width: PIXELS * PIXEL_PX, height: 10 }}
    />
  );
};
