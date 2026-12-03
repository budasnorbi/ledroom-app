import { useQuery } from "@tanstack/react-query";
import type { Rgb } from "@backend/nest/features/led/led.types";
import { trpc } from "@render/utils/trpc";
import { hexToRgb, rgbToHex } from "@render/utils/wled-fxdata";
import { Popover } from "radix-ui";
import { FC, useEffect, useRef, useState } from "react";
import { HexColorInput, HexColorPicker } from "react-colorful";
import { useWavesurferStore } from "../../store/wavesurfer.store";
import { showColors } from "../../utils/recolor";

/**
 * Delay before a color picked in the picker is applied, so dragging in it doesn't
 * save and re-render every lane on each step.
 */
const COLOR_COMMIT_MS = 150;
const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];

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
 * white and black as swatches, a free picker and a hex field. Closing it applies
 * a change still waiting.
 */
export const ColorPopover: FC<{ target: ColorTarget; onClose: () => void }> = ({
  target,
  onClose
}) => {
  const [value, setValue] = useState(rgbToHex(target.value));
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const settings = useQuery(trpc.songSettings.queryOptions({ songId: target.songId }));
  const songColors =
    settings.data?.palette ?? showColors(Object.values(useWavesurferStore.getState().ledRegions));
  const swatches: { rgb: Rgb; name: string }[] = [
    ...(songColors ?? []).map((rgb, i) => ({ rgb, name: i ? "Accent" : "Main" })),
    { rgb: WHITE, name: "White" },
    { rgb: BLACK, name: "Black" }
  ];

  const flush = () => {
    if (timer.current === undefined) return;
    clearTimeout(timer.current);
    timer.current = undefined;
    target.apply(hexToRgb(value));
  };
  // the picker going away (closed, another point) applies what is still waiting
  const latest = useRef(flush);
  latest.current = flush;
  useEffect(() => () => latest.current(), []);

  const pick = (hex: string) => {
    setValue(hex);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = undefined;
      target.apply(hexToRgb(hex));
    }, COLOR_COMMIT_MS);
  };
  const now = (rgb: Rgb, apply: (rgb: Rgb) => void) => {
    clearTimeout(timer.current);
    timer.current = undefined;
    setValue(rgbToHex(rgb));
    apply(rgb);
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
          <div className="flex gap-1.5" aria-label="Song colors">
            {swatches.map(({ rgb, name }) => (
              <button
                key={name}
                type="button"
                title={name}
                className="border rounded-md size-7 border-border hover:ring-2 hover:ring-ring"
                style={{ background: rgbToHex(rgb) }}
                onClick={() => now(rgb, target.apply)}
              />
            ))}
          </div>
          <HexColorPicker color={value} onChange={pick} />
          <HexColorInput
            color={value}
            onChange={pick}
            prefixed
            className="h-8 px-2 font-mono text-sm uppercase border rounded-md border-input bg-background"
          />
          {target.whole && (
            <button
              type="button"
              className="h-8 px-2 text-xs border rounded-md border-input hover:bg-accent"
              title="Remove the color curve: this color over the whole region"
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
