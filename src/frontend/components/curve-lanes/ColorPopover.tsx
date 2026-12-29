import { useQuery } from "@tanstack/react-query";
import type { Rgb } from "@backend/nest/features/led/led.types";
import { saveFailed } from "@render/utils/save-failed";
import { queryClient, trpc, trpcClient } from "@render/utils/trpc";
import { hexToRgb, rgbToHex } from "@render/utils/wled-fxdata";
import { Popover } from "radix-ui";
import { FC, useEffect, useRef, useState } from "react";
import { HexColorInput } from "react-colorful";
import { useWavesurferStore } from "../../store/wavesurfer.store";
import { showColors, usedColors } from "../../utils/recolor";

/**
 * Delay before a color picked in the picker is applied, so dragging in it doesn't
 * save and re-render every lane on each step.
 */
const COLOR_COMMIT_MS = 150;
const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];
/** Colors kept per song from its regions (newest first). */
const MAX_SAVED_COLORS = 12;

/**
 * A color being edited: where its point is in the lane, its color, how a change is
 * applied, and (for a curve) how to make the whole region that one color.
 */
export interface ColorTarget {
  songId: string;
  x: number;
  y: number;
  value: Rgb;
  apply: (rgb: Rgb) => void;
  whole?: (rgb: Rgb) => void;
}

/**
 * Color picker at a lane point: the song's two colors (picked, else the show's),
 * the colors in its regions now, those picked before, white and black as swatches, and a hex
 * field. Closing it applies a change still waiting and keeps a new color for the
 * song.
 */
export const ColorPopover: FC<{ target: ColorTarget; onClose: () => void }> = ({
  target,
  onClose
}) => {
  const [value, setValue] = useState(rgbToHex(target.value));
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const settings = useQuery(trpc.songSettings.queryOptions({ songId: target.songId }));
  // as they were when it opened, so the color being replaced can be picked again
  const [used] = useState(() =>
    usedColors(Object.values(useWavesurferStore.getState().ledRegions)).map(rgbToHex)
  );
  const songColors =
    settings.data?.palette ?? showColors(Object.values(useWavesurferStore.getState().ledRegions));
  const main = (songColors ?? []).map((rgb, i) => ({ rgb, name: i ? "Accent" : "Main" }));
  const neutral: { rgb: Rgb; name: string }[] = [
    { rgb: WHITE, name: "White" },
    { rgb: BLACK, name: "Black" }
  ];
  const known = new Set([...main, ...neutral].map(({ rgb }) => rgbToHex(rgb)));
  const saved = [...new Set([...used, ...(settings.data?.colors ?? []).map(rgbToHex)])]
    .filter((hex) => !known.has(hex))
    .map((hex) => ({ rgb: hexToRgb(hex), name: hex.toUpperCase() }));

  // the last color applied: kept for the song when the picker goes away
  const applied = useRef<Rgb | null>(null);
  const apply = (rgb: Rgb, to = target.apply) => {
    applied.current = rgb;
    to(rgb);
  };
  const remember = () => {
    const rgb = applied.current;
    if (!rgb || known.has(rgbToHex(rgb))) return;
    const key = trpc.songSettings.queryKey({ songId: target.songId });
    const before = queryClient.getQueryData(key)?.colors ?? [];
    const colors = [rgb, ...before.filter((c) => rgbToHex(c) !== rgbToHex(rgb))].slice(
      0,
      MAX_SAVED_COLORS
    );
    queryClient.setQueryData(key, (old) => ({ ...old, songId: target.songId, colors }));
    trpcClient.updateSongSettings.mutate({ songId: target.songId, colors }).catch(saveFailed);
  };

  const flush = () => {
    if (timer.current !== undefined) {
      clearTimeout(timer.current);
      timer.current = undefined;
      apply(hexToRgb(value));
    }
    remember();
  };
  // the picker going away (closed, another point) applies what is still waiting
  const latest = useRef(flush);
  latest.current = flush;
  useEffect(() => () => latest.current(), []);

  const pick = (hex: string) => {
    setValue(hex);
    // only whole #rrggbb colors (#abc on the way to #abcdef is not one)
    if (hex.length !== 7) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = undefined;
      apply(hexToRgb(hex));
    }, COLOR_COMMIT_MS);
  };
  const now = (rgb: Rgb, to?: (rgb: Rgb) => void) => {
    clearTimeout(timer.current);
    timer.current = undefined;
    setValue(rgbToHex(rgb));
    apply(rgb, to);
  };

  return (
    <Popover.Root open onOpenChange={(open) => !open && onClose()}>
      {/* anchored at the point being edited */}
      <Popover.Anchor asChild>
        <span
          className="absolute pointer-events-none size-0"
          style={{ left: target.x, top: target.y }}
        />
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          sideOffset={10}
          collisionPadding={8}
          className="z-50 flex flex-col gap-2 p-2 border rounded-lg shadow-xl bg-popover text-popover-foreground"
        >
          {main.length > 0 && (
            <div className="flex gap-3" role="group" aria-label="Song colors">
              {main.map(({ rgb, name }) => (
                <button
                  key={name}
                  type="button"
                  title={name}
                  className="group flex items-center gap-1.5 text-xs"
                  onClick={() => now(rgb)}
                >
                  <span
                    className="border rounded-md size-7 border-border group-hover:ring-2 group-hover:ring-ring"
                    style={{ background: rgbToHex(rgb) }}
                  />
                  {name}
                </button>
              ))}
            </div>
          )}
          <div className="flex flex-wrap gap-1.5 max-w-52" role="group" aria-label="Other colors">
            {[...saved, ...neutral].map(({ rgb, name }) => (
              <button
                key={name}
                type="button"
                title={name}
                className="border rounded-md size-7 border-border hover:ring-2 hover:ring-ring"
                style={{ background: rgbToHex(rgb) }}
                onClick={() => now(rgb)}
              />
            ))}
          </div>
          <HexColorInput
            color={value}
            onChange={pick}
            prefixed
            autoFocus
            aria-label="Hex color"
            onFocus={(e) => e.currentTarget.select()}
            onKeyDown={(e) => e.key === "Enter" && onClose()}
            className="h-8 px-2 font-mono text-sm uppercase border rounded-md border-input bg-field"
          />
          {target.whole && (
            <button
              type="button"
              className="h-8 px-2 text-xs border rounded-md border-input hover:bg-accent"
              title="Remove the color curve: this color over the whole region"
              disabled={value.length !== 7}
              onClick={() => {
                now(hexToRgb(value), target.whole!);
                onClose();
              }}
            >
              Whole region in this color
            </button>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
};
