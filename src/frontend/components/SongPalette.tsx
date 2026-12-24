import { useQuery, useMutation } from "@tanstack/react-query";
import type { Rgb } from "@backend/nest/features/led/led.types";
import { queryClient, trpc } from "@render/utils/trpc";
import { hexToRgb, rgbToHex } from "@render/utils/wled-fxdata";
import { FC, useEffect, useRef, useState } from "react";
import { HexColorInput } from "react-colorful";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { recolorRegions, showColors, usesColors } from "../utils/recolor";
import { replaceRegions } from "../utils/region-history";
import { Button } from "./ui/button";
import { Switch } from "./ui/switch";

const PICK_DEBOUNCE_MS = 250;

type Regions = Parameters<typeof replaceRegions>[0];

const Swatch: FC<{ color: Rgb; className?: string }> = ({ color, className = "size-4" }) => (
  <span
    className={`inline-block rounded-sm border border-border ${className}`}
    style={{ background: rgbToHex(color) }}
  />
);

/**
 * The song's two colors: shows the current ones (picked, else the show's), and
 * lets the user pick their own, or go back to automatic. Picked
 * colors are kept for the song (Generate uses them) and, unless switched off,
 * recolor the current show right away (one undo step).
 */
export const SongPalette: FC<{ songId: string }> = ({ songId }) => {
  const settings = useQuery(trpc.songSettings.queryOptions({ songId }));
  const update = useMutation(trpc.updateSongSettings.mutationOptions());
  const regions = useWavesurferStore((s) => s.ledRegions);
  const [open, setOpen] = useState(false);
  const [recolor, setRecolor] = useState(true);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!panel.current?.contains(e.target as Node)) setOpen(false);
    };
    // capture: closes before the player's own Escape (clear selection) sees the key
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

  /** The show before the colors picked last, its colors then, and the show they made. */
  const last = useRef<{ base: Regions; from: [Rgb, Rgb]; after: Regions } | null>(null);

  const picked = settings.data?.palette ?? null;
  const current = picked ?? showColors(Object.values(regions));

  const choose = (palette: [Rgb, Rgb] | null) => {
    // Automatic replaces a picker change still waiting
    if (pending.current) {
      clearTimeout(pending.current.timer);
      pending.current = null;
      setDraft(null);
    }
    const change = { songId, palette };
    queryClient.setQueryData(trpc.songSettings.queryKey({ songId }), (old) => ({
      ...old,
      ...change
    }));
    update.mutate(change);
    const show = useWavesurferStore.getState().ledRegions;
    // the colors picked last, while the show has them: counted, the main and the
    // accent can come out the other way round
    let from =
      picked && usesColors(Object.values(show), picked) ? picked : showColors(Object.values(show));
    let base = show;
    // nothing edited since the last pick: from the show before it, where its colors can still
    // be told apart (after a white accent, from the show's own whites)
    if (last.current?.after === show) ({ base, from } = last.current);
    if (!recolor || !palette || !from) return;
    replaceRegions(recolorRegions(base, from, palette));
    last.current = { base, from, after: useWavesurferStore.getState().ledRegions };
  };

  // Dragging in the color picker fires a change per mouse move; each one would save,
  // recolor the whole show and add an undo step. The picker shows a local draft and
  // the change is applied once the drag pauses (or the panel goes away).
  const [draft, setDraft] = useState<[Rgb, Rgb] | null>(null);
  const pending = useRef<{ timer: ReturnType<typeof setTimeout>; apply: () => void } | null>(null);
  const flush = () => {
    if (!pending.current) return;
    clearTimeout(pending.current.timer);
    const { apply } = pending.current;
    pending.current = null;
    apply();
  };
  const pick = (next: [Rgb, Rgb]) => {
    setDraft(next);
    if (pending.current) clearTimeout(pending.current.timer);
    const apply = () => {
      choose(next);
      setDraft(null);
    };
    pending.current = { timer: setTimeout(flush, PICK_DEBOUNCE_MS), apply };
  };
  useEffect(() => {
    if (!open) flush();
  }, [open]);
  useEffect(() => () => flush(), []);
  const shown = draft ?? current;

  return (
    <div className="relative" ref={panel}>
      <Button
        variant="outline"
        size="sm"
        onClick={() => setOpen(!open)}
        title={picked ? "The song's own colors" : "The song's colors (automatic)"}
        aria-label="Song colors"
      >
        {shown ? (
          <>
            <Swatch color={shown[0]} />
            <Swatch color={shown[1]} />
          </>
        ) : (
          "Colors"
        )}
      </Button>
      {open && (
        <div className="absolute right-0 z-50 flex flex-col gap-2 p-3 mt-1 text-xs border rounded-lg shadow-lg w-60 bg-popover text-popover-foreground">
          <div className="flex flex-col gap-1.5">
            {(["Main", "Accent"] as const).map((label, i) => (
              <label key={label} className="flex items-center gap-1.5">
                <Swatch color={shown?.[i] ?? [255, 255, 255]} className="size-5 shrink-0" />
                <HexColorInput
                  aria-label={label}
                  prefixed
                  className="w-20 h-7 px-1.5 font-mono uppercase border rounded-md border-input bg-background"
                  color={rgbToHex(shown?.[i] ?? [255, 255, 255])}
                  onChange={(hex) => {
                    // only whole #rrggbb colors (#abc on the way to #abcdef is not one)
                    if (hex.length !== 7) return;
                    const next = [
                      ...(shown ?? [
                        [255, 255, 255],
                        [255, 255, 255]
                      ])
                    ] as [Rgb, Rgb];
                    next[i] = hexToRgb(hex);
                    pick(next);
                  }}
                />
                {label}
              </label>
            ))}
          </div>
          <Switch checked={recolor} onChange={setRecolor} label="Recolor this show" />
          <Button
            variant="ghost"
            size="xs"
            disabled={!picked}
            onClick={() => choose(null)}
            title="Generate picks the colors again (from the cover, the AI or the rules)"
          >
            Automatic colors
          </Button>
        </div>
      )}
    </div>
  );
};
