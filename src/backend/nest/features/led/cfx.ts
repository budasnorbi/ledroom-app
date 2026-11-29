import type { WledEffect } from "./led.types";

/** Knob positions this close to the center (of -1..1) leave the lights alone. */
export const CFX_DEAD_ZONE = 0.03;

/**
 * A deck's Color FX knob on its lights, like the filter on its sound: turned
 * left (to -1) the effect fades to black, turned right (to +1) its colors wash
 * out to white while it keeps moving; at the center the effect stays as it is.
 */
export function withCfx(effect: WledEffect, cfx: number): WledEffect {
  const v = Math.max(-1, Math.min(1, Number.isFinite(cfx) ? cfx : 0));
  if (Math.abs(v) <= CFX_DEAD_ZONE) return effect;
  if (v < 0) return { ...effect, bri: Math.round((effect.bri ?? 255) * (1 + v)) };
  const wash = (c: number) => Math.round(c + (255 - c) * v);
  return {
    ...effect,
    col: effect.col.map(([r, g, b]) => [wash(r), wash(g), wash(b)]) as WledEffect["col"]
  };
}
