import type { Rgb, WledEffect } from "@backend/nest/features/led/led.types";
import { FC, useEffect, useRef } from "react";
import { PREVIEW_COLORS, previewFrame, previewPosition } from "../utils/effect-preview";
import { DEFAULT_WLED_EFFECT, effectWithDefaults } from "../utils/wled-fxdata";
import { previewPeriod } from "@backend/nest/features/led/effect-catalog";

/** Pixels drawn per preview, and their size (css px). */
const PIXELS = 72;
const PIXEL_PX = 3;
const HEIGHT_PX = 10;

/** Every mounted preview draws from one animation loop. */
const drawers = new Set<(now: number) => void>();
let frame = 0;
function loop(now: number) {
  drawers.forEach((draw) => draw(now));
  frame = drawers.size ? requestAnimationFrame(loop) : 0;
}

/**
 * Animated mini strip of an effect with its default settings on the song's
 * beat, in `colors` (the song's; fixed preview colors without), so effects can
 * be compared in the picker. Renders nothing for effects without a preview.
 */
export const EffectPreview: FC<{
  id: number;
  name: string;
  fxdata: string | undefined;
  colors?: [Rgb, Rgb, Rgb];
}> = ({ id, name, fxdata, colors = PREVIEW_COLORS }) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  const hasPreview = previewFrame(name, defaults(id, name, fxdata, colors), 1, 0, true) !== null;

  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx || !hasPreview) return;
    const effect = defaults(id, name, fxdata, colors);
    const image = ctx.createImageData(PIXELS, 1);
    let lastCycle = -1;
    const draw = (now: number) => {
      const pos = previewPosition(now, effect.period ?? 1);
      const rgb = previewFrame(name, effect, PIXELS, pos, Math.floor(pos) !== lastCycle);
      lastCycle = Math.floor(pos);
      if (!rgb) return;
      for (let i = 0; i < PIXELS; i++) {
        image.data.set([rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2], 255], i * 4);
      }
      ctx.putImageData(image, 0, 0);
    };
    drawers.add(draw);
    if (!frame) frame = requestAnimationFrame(loop);
    return () => {
      drawers.delete(draw);
    };
  }, [id, name, fxdata, hasPreview, colors]);

  if (!hasPreview) return null;
  return (
    <canvas
      ref={canvas}
      width={PIXELS}
      height={1}
      className="ml-auto shrink-0 rounded-sm bg-black [image-rendering:pixelated]"
      style={{ width: PIXELS * PIXEL_PX, height: HEIGHT_PX }}
    />
  );
};

/** The effect as WLED loads it (default sliders), in `colors` and its starting period. */
function defaults(
  id: number,
  name: string,
  fxdata: string | undefined,
  colors: [Rgb, Rgb, Rgb]
): WledEffect {
  const effect = effectWithDefaults(fxdata, id, { ...DEFAULT_WLED_EFFECT, col: colors });
  return { ...effect, clock: true, period: previewPeriod(name) };
}
