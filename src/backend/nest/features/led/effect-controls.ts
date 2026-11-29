/**
 * WLED effect metadata parsing. Each `/json/fxdata` entry has the form
 * `sliders;colors;palette;flags;defaults`, e.g. `!,Size,,Blur;!,!;!;1;sx=24,pal=50`:
 *  - sliders: up to 5 slider labels (sx, ix, c1, c2, c3) then 3 checkbox labels (o1..o3);
 *    empty = hidden, `!` = WLED's default label
 *  - colors: up to 3 color slot labels
 *  - palette: non-empty = palette used (optionally `label=defaultPal`)
 *  - defaults: `key=value` pairs, read from the text after the last `;`
 * An empty entry means "no metadata": WLED then shows speed + intensity, all
 * colors and the palette. Rules mirror WLED's `setEffectParameters()` in
 * wled00/data/index.js and `extractModeDefaults()` in wled00/util.cpp.
 */

export type SliderKey = "sx" | "ix" | "c1" | "c2" | "c3";
export type OptionKey = "o1" | "o2" | "o3";

export interface EffectControls {
  sliders: { key: SliderKey; label: string }[];
  options: { key: OptionKey; label: string }[];
  /** Color slot index (0..2) + label. */
  colors: { index: number; label: string }[];
  palette: { label: string } | null;
}

export const SLIDER_KEYS: SliderKey[] = ["sx", "ix", "c1", "c2", "c3"];
export const OPTION_KEYS: OptionKey[] = ["o1", "o2", "o3"];
const DEFAULT_SLIDER_LABELS = ["Speed", "Intensity", "Custom 1", "Custom 2", "Custom 3"];
const DEFAULT_OPTION_LABELS = ["Option 1", "Option 2", "Option 3"];
const DEFAULT_COLOR_LABELS = ["Fx", "Bg", "Cs"];

const split = (s: string | undefined): string[] => (s ? s.split(",") : []);

export function parseEffectControls(fxdata: string | undefined, fxId: number): EffectControls {
  const data = fxdata ?? "";
  const defined = data.length > 0;
  const parts = defined ? data.split(";") : [];
  const sl = split(parts[0]);
  const co = split(parts[1]);
  const pa = split(parts[2]);

  const label = (raw: string | undefined, fallback: string) =>
    raw && raw !== "!" ? raw : fallback;

  const sliders = SLIDER_KEYS.flatMap((key, i) => {
    // Without metadata, WLED shows speed + intensity for built-in effects (< 128).
    const shown = defined ? !!sl[i] : i < (fxId < 128 ? 2 : SLIDER_KEYS.length);
    return shown ? [{ key, label: label(sl[i], DEFAULT_SLIDER_LABELS[i]) }] : [];
  });

  const options = OPTION_KEYS.flatMap((key, i) =>
    sl[5 + i] ? [{ key, label: label(sl[5 + i], DEFAULT_OPTION_LABELS[i]) }] : []
  );

  const colors = [0, 1, 2].flatMap((index) => {
    if (!defined) return [{ index, label: String(index + 1) }];
    return co[index] ? [{ index, label: label(co[index], DEFAULT_COLOR_LABELS[index]) }] : [];
  });

  let palette: EffectControls["palette"] = null;
  if (!defined) palette = { label: "Palette" };
  else if (pa[0] && isNaN(Number(pa[0]))) {
    palette = { label: label(pa[0].split("=")[0], "Palette") };
  }

  return { sliders, options, colors, palette };
}

/** The `key=value` defaults of an fxdata entry (the text after its last `;`), as numbers. */
export function parseEffectDefaults(fxdata: string | undefined): Map<string, number> {
  const lastSection = fxdata?.includes(";") ? fxdata.slice(fxdata.lastIndexOf(";") + 1) : "";
  return new Map(
    lastSection
      .split(",")
      .map((kv) => kv.split("="))
      .filter(([k, v]) => k && v !== undefined)
      .map(([k, v]) => [k.trim(), parseInt(v, 10)] as const)
  );
}
