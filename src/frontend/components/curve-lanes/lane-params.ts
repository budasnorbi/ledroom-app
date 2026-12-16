import { isColorParam, NUMERIC_PARAMS, PARAM_RANGE } from "@backend/nest/features/led/automation";
import { directionMode } from "@backend/nest/features/led/effect-catalog";
import type {
  AutomationParam,
  Region as LedRegion,
  Rgb,
  WledCatalog
} from "@backend/nest/features/led/led.types";
import { parseEffectControls } from "@render/utils/wled-fxdata";
import { colorLabel, paramHelp, paramLabel } from "@render/utils/param-help";
import { isClockEffect, periodText } from "@render/utils/wled-timing";

/** Height of a value lane (px): tall enough to tell nearby values apart by eye. */
export const LANE_HEIGHT = 120;
/** Color lanes only hold a gradient band, so they stay low. */
export const COLOR_LANE_HEIGHT = 56;
export const PAD_Y = 6;
/** Height of a curve's caption line (px). */
export const CAPTION_HEIGHT = 14;
/** Color lanes: the gradient band sits under the caption; its points on the band's middle. */
export const COLOR_BAND_TOP = CAPTION_HEIGHT + 6;
export const COLOR_BAND_HEIGHT = COLOR_LANE_HEIGHT - PAD_Y - COLOR_BAND_TOP;
export const COLOR_BAND_Y = COLOR_BAND_TOP + COLOR_BAND_HEIGHT / 2;
/** Snap step for 0–255 values while dragging (Alt: no snapping). */
export const VALUE_SNAP_STEP = 5;
/** Brightness is shown and edited in percent; stored 0–255, fractions kept (fine fades on 16 bit LEDs). */
const BRI_PERCENT = 255 / 100;

/** The step a lane value snaps to (`fine`: the Alt step), in stored units. */
export function snapStep(param: AutomationParam, fine: boolean): number {
  if (param === "bri") return fine ? BRI_PERCENT / 10 : BRI_PERCENT;
  if (param === "dir") return fine ? 0.01 : 0.05; // 1 % / 5 % of full speed
  const range = PARAM_RANGE[param as (typeof NUMERIC_PARAMS)[number]];
  return fine || param === "period" || range.max - range.min < 255 ? 1 : VALUE_SNAP_STEP;
}

const PARAM_LABELS: Record<AutomationParam, string> = {
  period: "Period (beats)",
  sx: "Speed",
  ix: "Intensity",
  c1: "Custom 1",
  c2: "Custom 2",
  c3: "Custom 3",
  bri: "Brightness",
  dir: "Direction",
  col0: "Color 1",
  col1: "Color 2",
  col2: "Color 3"
};
export const ALL_PARAMS = Object.keys(PARAM_LABELS) as AutomationParam[];

/**
 * Parameters a region's effect actually uses, with the effect's own names (from
 * the device's fxdata): its declared sliders and colors, brightness, and the
 * period and direction only for clock (Fest) effects on the beat (not following
 * melody notes). Clock effects take their speed from the period, so their speed
 * slider is left out. Without the device's catalog, every parameter is offered
 * with generic names.
 */
export function effectParams(
  region: LedRegion,
  catalog: WledCatalog | undefined
): {
  params: AutomationParam[];
  labels: Record<AutomationParam, string>;
  /** What each parameter does to this effect (the lane's info tooltip). */
  help: Partial<Record<AutomationParam, string>>;
} {
  const labels = { ...PARAM_LABELS };
  const help: Partial<Record<AutomationParam, string>> = {};
  for (const p of ALL_PARAMS) help[p] = paramHelp(p, labels[p]);
  if (!catalog) return { params: ALL_PARAMS, labels, help };
  const fx = region.effect.fx;
  const name = catalog.effects[fx];
  const clock = isClockEffect(catalog.effects[fx]);
  const controls = parseEffectControls(catalog.fxdata[fx], fx);
  const params: AutomationParam[] = [];
  if (clock && !region.effect.follow) params.push("period", "dir");
  // below 0 the effect plays backwards, or starts from the other end (DirectionMode)
  if (directionMode(catalog.effects[fx], region.effect) === "reverse") {
    labels.dir = "Reverse";
    help.dir =
      "Which way the effect plays and how fast, as a share of its full speed: above 0 forward, below 0 backwards in time, 0 stands still.";
  }
  for (const { key, label } of controls.sliders) {
    if (clock && key === "sx") continue;
    params.push(key);
    labels[key] = paramLabel(label);
    help[key] = paramHelp(key, label, name);
  }
  params.push("bri");
  for (const { index, label } of controls.colors) {
    const p = `col${index}` as AutomationParam;
    params.push(p);
    labels[p] = colorLabel(label);
    help[p] = paramHelp(p, label, name);
  }
  return { params, labels, help };
}

/** The region's own (not curved) setting of a parameter: where a new curve starts. */
export function baseValue(region: LedRegion, p: AutomationParam): number | Rgb {
  const e = region.effect;
  if (p === "period") return Math.log2(e.period ?? 1);
  if (p === "bri") return e.bri ?? 255;
  if (p === "dir") return e.dir ?? 1;
  if (isColorParam(p)) return e.col[Number(p.slice(3))];
  return e[p];
}

/** Display text of a lane value. */
export function formatValue(param: AutomationParam, v: number): string {
  if (param === "period") return periodText(Math.pow(2, v));
  if (param === "bri") return `${Math.round((v / BRI_PERCENT) * 10) / 10} %`;
  if (param === "dir") {
    const pct = Math.round(Math.abs(v) * 100);
    return pct === 0 ? "stop" : `${v > 0 ? "▶" : "◀"} ${pct} %`;
  }
  return `${Math.round(v)}`;
}

/** How a numeric lane maps values to heights and back. */
export interface LaneScale {
  range: { min: number; max: number };
  /** The lane's height (px). */
  height: number;
  toY: (v: number) => number;
  /** Value at lane height y, snapped (see laneScale) unless `free`. */
  fromY: (y: number, free: boolean) => number;
  /** A larger value is drawn higher (false for the period: shorter cycles are higher). */
  risesWithValue: boolean;
}

/**
 * The scale of a lane. Period: shorter cycles (faster) are higher, so a speed-up
 * reads as a rising curve (32 beats at the bottom, 1/32 at the top), and values
 * snap to whole beat lengths only, also with Alt (other speeds drift off the beat).
 * Other lanes snap to snapStep().
 */
export function laneScale(param: AutomationParam): LaneScale {
  const color = isColorParam(param);
  const range = color ? { min: 0, max: 1 } : PARAM_RANGE[param as (typeof NUMERIC_PARAMS)[number]];
  const invert = param === "period";
  const height = color ? COLOR_LANE_HEIGHT : LANE_HEIGHT;
  const inner = height - 2 * PAD_Y;
  return {
    range,
    height,
    risesWithValue: !invert,
    toY: (v) => {
      const n = (v - range.min) / (range.max - range.min);
      return PAD_Y + (invert ? n : 1 - n) * inner;
    },
    fromY: (y, free) => {
      const fromTop = Math.max(0, Math.min(1, (y - PAD_Y) / inner));
      const v = range.min + (invert ? fromTop : 1 - fromTop) * (range.max - range.min);
      if (param === "period") return Math.round(v);
      const step = snapStep(param, free);
      return Math.max(range.min, Math.min(range.max, Math.round(v / step) * step));
    }
  };
}
