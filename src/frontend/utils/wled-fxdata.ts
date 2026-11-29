export {
  DEFAULT_WLED_EFFECT,
  effectWithDefaults
} from "@backend/nest/features/led/effect-defaults";
export {
  parseEffectControls,
  type EffectControls,
  type OptionKey,
  type SliderKey
} from "@backend/nest/features/led/effect-controls";

export interface EffectEntry {
  id: number;
  name: string;
  /** Display label with WLED's 2D marker (▦). */
  label: string;
}

/**
 * Effects as WLED's own list shows them (wled00/data/index.js): Solid first,
 * then by name; reserved slots skipped; 2D-only effects (flags contain '2' but
 * not '1') hidden unless the device is a matrix, since they draw nothing on a
 * strip. Audio-reactive effects (flags 'v' volume / 'f' frequency) are left out:
 * the timeline drives the lights, not sound input.
 */
export function sortedEffects(names: string[], fxdata: string[], is2D: boolean): EffectEntry[] {
  return names
    .map((name, id) => ({ id, name, flags: (fxdata[id] ?? "").split(";")[3] ?? "" }))
    .filter(({ name, flags }) => {
      if (name === "RSVD" || name === "-") return false;
      if (/[vf]/.test(flags)) return false;
      return is2D || !flags.includes("2") || flags.includes("1");
    })
    .map(({ id, name, flags }) => ({ id, name, label: flags.includes("2") ? `${name} ▦` : name }))
    .sort((a, b) => (a.id === 0 ? -1 : b.id === 0 ? 1 : a.name.localeCompare(b.name)));
}

export const rgbToHex = ([r, g, b]: readonly number[]): string =>
  "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");

export const hexToRgb = (hex: string): [number, number, number] => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
