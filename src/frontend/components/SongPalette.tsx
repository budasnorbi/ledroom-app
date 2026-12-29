import { useQuery, useMutation } from "@tanstack/react-query";
import type { Rgb } from "@backend/nest/features/led/led.types";
import { newPair } from "@backend/nest/features/led/song-palette";
import { queryClient, trpc } from "@render/utils/trpc";
import { hexToRgb, rgbToHex } from "@render/utils/wled-fxdata";
import { Popover } from "radix-ui";
import { FC, useEffect, useRef, useState } from "react";
import { HexColorInput } from "react-colorful";
import { useWavesurferStore } from "../store/wavesurfer.store";
import { recolorRegions, showColors, unifyColors, usesColors } from "../utils/recolor";
import { replaceRegions } from "../utils/region-history";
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
} from "./ui/alert-dialog";
import { Button } from "./ui/button";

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
 * lets the user pick their own or have new ones generated. Picked colors are kept for the song (Generate
 * uses them) and recolor the current show right away (one undo step).
 */
export const SongPalette: FC<{ songId: string }> = ({ songId }) => {
  const settings = useQuery(trpc.songSettings.queryOptions({ songId }));
  const update = useMutation(trpc.updateSongSettings.mutationOptions());
  const regions = useWavesurferStore((s) => s.ledRegions);
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  // read when asked: new colors are ones no other song has
  const all = useQuery(trpc.listSongSettings.queryOptions(undefined, { enabled: asking }));

  /** The show before the colors picked last, its colors then, and the show they made. */
  const last = useRef<{ base: Regions; from: [Rgb, Rgb]; after: Regions } | null>(null);

  const picked = settings.data?.palette ?? null;
  const current = picked ?? showColors(Object.values(regions));

  const save = (palette: [Rgb, Rgb]) => {
    const change = { songId, palette };
    queryClient.setQueryData(trpc.songSettings.queryKey({ songId }), (old) => ({
      ...old,
      ...change
    }));
    update.mutate(change);
  };

  const generate = () => {
    const used = (all.data ?? []).flatMap((s) =>
      s.songId !== songId && s.palette ? [s.palette] : []
    );
    const palette = newPair(used, current);
    save(palette);
    const show = useWavesurferStore.getState().ledRegions;
    replaceRegions(unifyColors(show, current ?? palette, palette));
  };

  const choose = (palette: [Rgb, Rgb]) => {
    save(palette);
    const show = useWavesurferStore.getState().ledRegions;
    // the colors picked last, while the show has them: counted, the main and the
    // accent can come out the other way round
    let from =
      picked && usesColors(Object.values(show), picked) ? picked : showColors(Object.values(show));
    let base = show;
    // nothing edited since the last pick: from the show before it, where its colors can still
    // be told apart (after a white accent, from the show's own whites)
    if (last.current?.after === show) ({ base, from } = last.current);
    if (!from) return;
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
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <Button
          variant="outline"
          size="sm"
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
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label="Song colors"
          align="start"
          sideOffset={4}
          collisionPadding={8}
          // the key is not the player's too (clear selection)
          onEscapeKeyDown={(e) => e.stopPropagation()}
          className="z-50 flex flex-col gap-2 p-3 text-xs border rounded-lg shadow-lg w-60 bg-popover text-popover-foreground"
        >
          <div className="flex flex-col gap-1.5">
            {(["Main", "Accent"] as const).map((label, i) => (
              <label key={label} className="flex items-center gap-1.5">
                <Swatch color={shown?.[i] ?? [255, 255, 255]} className="size-5 shrink-0" />
                <HexColorInput
                  aria-label={label}
                  prefixed
                  className="w-20 h-7 px-1.5 font-mono uppercase border rounded-md border-input bg-field"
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
          <AlertDialog open={asking} onOpenChange={setAsking}>
            <AlertDialogTrigger asChild>
              <Button variant="outline" size="sm">
                Generate new colors
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Generate new colors for this song?</AlertDialogTitle>
                <AlertDialogDescription>
                  {all.isError
                    ? "The other songs' colors could not be read. Close this and try again."
                    : "The song gets a new main and accent color that no other song has. Every region's effect and color curves change to these two, also colors you set by hand. Black and white stay, and so do the effects, their timing and brightness. Ctrl+Z brings the regions' old colors back."}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction disabled={!all.data || all.isFetching} onClick={generate}>
                  Generate new colors
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
};
