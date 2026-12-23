import { parseEffectDefaults } from "./effect-controls";
import { WledEffect } from "./led.types";

/** custom3 is a 5-bit field on the device (wled00/json.cpp clamps it to 0..31). */
export const C3_MAX = 31;

/** Matches WLED firmware defaults (wled00/FX.h DEFAULT_*). */
export const DEFAULT_WLED_EFFECT: WledEffect = {
  fx: 0,
  sx: 128,
  ix: 128,
  c1: 128,
  c2: 128,
  c3: 16,
  o1: false,
  o2: false,
  o3: false,
  pal: 0,
  col: [
    [255, 160, 0],
    [0, 0, 0],
    [0, 0, 0]
  ]
};

/** Effect settings WLED would load when switching to `fxId` (keeps the current colors). */
export function effectWithDefaults(
  fxdata: string | undefined,
  fxId: number,
  current: WledEffect
): WledEffect {
  const defaults = parseEffectDefaults(fxdata);
  const num = (key: string, fallback: number, max = 255) => {
    const v = defaults.get(key);
    return v !== undefined && !isNaN(v) ? Math.max(0, Math.min(max, v)) : fallback;
  };

  return {
    ...current,
    fx: fxId,
    // the old effect's name would bring it back: regions follow names to their numbers
    fxName: fxId === current.fx ? current.fxName : undefined,
    sx: num("sx", DEFAULT_WLED_EFFECT.sx),
    ix: num("ix", DEFAULT_WLED_EFFECT.ix),
    c1: num("c1", DEFAULT_WLED_EFFECT.c1),
    c2: num("c2", DEFAULT_WLED_EFFECT.c2),
    c3: num("c3", DEFAULT_WLED_EFFECT.c3, C3_MAX),
    o1: num("o1", 0) > 0,
    o2: num("o2", 0) > 0,
    o3: num("o3", 0) > 0,
    pal: num("pal", 0)
  };
}
