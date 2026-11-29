import type { WledEffect } from "./led.types";

/** Name WLED gives an unused effect slot. */
const RESERVED = "RSVD";

/**
 * The effect with its name kept next to its number (`fxName`), so it survives a
 * firmware whose effect list is laid out differently: `names` = the device's
 * effect list (index = number).
 * - no name yet: takes the name of its number (if that slot is in use)
 * - the number now holds another effect: moves to the number with its name
 * - its name is gone from the device: unchanged
 * Returns the same object when nothing changes.
 */
export function withEffectName(effect: WledEffect, names: readonly string[]): WledEffect {
  const current = names[effect.fx];
  if (!effect.fxName)
    return current && current !== RESERVED ? { ...effect, fxName: current } : effect;
  if (current === effect.fxName) return effect;
  const fx = names.indexOf(effect.fxName);
  return fx >= 0 ? { ...effect, fx } : effect;
}
