import z from "zod";
import { alignToBars, fitPeriod, isSteppedParam } from "./automation";
import { bpmOver, tempoChanges } from "./tempo";
import { AutomationSchema, RgbSchema, SectionKindSchema, WledEffectSchema } from "./led.schemas";
import type { Automation, AutomationParam, Keyframe, Region, Rgb, WledEffect } from "./led.types";
import type { SongGrid } from "./region-links";

/**
 * The effect bank: looks saved from regions (effect, settings, curves)
 * to put on other regions, in any song, without making them again. A look
 * adapts to where it lands: its colors become that song's colors, its curves
 * stretch to that region's length, its cycles line up with that song's bars, and
 * its effect is found by name on that strip. Shared by the backend (storage) and
 * the renderer (saving and applying).
 */

/** Looks kept at most. */
export const MAX_LOOKS = 200;

export const SavedLookSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1).max(60),
  /** The music it was made for (calm, build, drop); null: any. */
  kind: SectionKindSchema.nullable(),
  /** The effect's name on the strip: a look finds its effect by name, not by number. */
  effectName: z.string().min(1),
  /** The effect as saved, in the colors of the song it was saved from. */
  effect: WledEffectSchema,
  /** That song's main and accent color; colors equal to them follow the song a look is put on. */
  palette: z.tuple([RgbSchema, RgbSchema]).nullable(),
  automation: AutomationSchema.optional(),
  /** Length (ms) of the region it was saved from: its curves stretch from this. */
  lengthMs: z.number().positive()
});
export type SavedLook = z.infer<typeof SavedLookSchema>;

export const SavedLooksSchema = z.array(SavedLookSchema).max(MAX_LOOKS);

const sameColor = (a: readonly number[], b: readonly number[]) =>
  a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/** Every color a look shows: its three color slots and the points of its color curves. */
function lookColors(effect: WledEffect, automation: Automation | undefined): Rgb[] {
  const curve = (["col0", "col1", "col2"] as const).flatMap((p) =>
    (automation?.[p] ?? []).flatMap((k) => (Array.isArray(k.v) ? [k.v] : []))
  );
  return [...effect.col, ...curve];
}

/**
 * The palette a look's colors belong to: of `candidates` (the show's colors, the
 * song's colors) the pair most of the look's colors come from; null when none of
 * its colors is from any (a look colored by hand keeps its colors everywhere).
 */
export function lookPalette(
  effect: WledEffect,
  automation: Automation | undefined,
  candidates: ([Rgb, Rgb] | null | undefined)[]
): [Rgb, Rgb] | null {
  const colors = lookColors(effect, automation);
  let best: [Rgb, Rgb] | null = null;
  let bestHits = 0;
  for (const pair of candidates) {
    if (!pair) continue;
    const hits = colors.filter((c) => sameColor(c, pair[0]) || sameColor(c, pair[1])).length;
    if (hits > bestHits) {
      best = pair;
      bestHits = hits;
    }
  }
  return best;
}

/**
 * A region's look, ready to save. Left out: what belongs to the region itself
 * (its place, its name) and to its song (its cycle
 * phase and a period fitted to its length are worked out again where it lands).
 */
export function lookFromRegion(
  region: Pick<Region, "effect" | "automation" | "startMs" | "endMs">,
  meta: { id: string; name: string; kind: SavedLook["kind"]; effectName: string },
  palette: [Rgb, Rgb] | null
): SavedLook {
  return {
    ...meta,
    effect: { ...region.effect, fxName: meta.effectName },
    palette,
    automation: region.automation,
    lengthMs: Math.max(1, region.endMs - region.startMs)
  };
}

/** `color` in the song a look is put on: the look's main becomes that song's main, its accent the accent. */
function recolor(color: Rgb, from: [Rgb, Rgb] | null, to: [Rgb, Rgb] | null): Rgb {
  if (!from || !to) return color;
  if (sameColor(color, from[0])) return to[0];
  if (sameColor(color, from[1])) return to[1];
  return color;
}

/**
 * A look's curves on a region of another length: stretched, so a ramp over the
 * whole region stays one (a build still builds to its end). The steps of a
 * staircase lane (speed, counts) land on whole beats inside the region; steps that
 * end up on the same beat: the later one wins. `beats` are the region's own (ms from its
 * start) where the song's tempo changes in it, else they are `beatMs` apart.
 */
export function stretchAutomation(
  automation: Automation,
  fromMs: number,
  toMs: number,
  beatMs?: number,
  beats?: number[]
): Automation {
  if (fromMs === toMs || !(fromMs > 0) || !(toMs > 0)) return automation;
  const scale = toMs / fromMs;
  const out: Automation = {};
  for (const [param, keys] of Object.entries(automation) as [AutomationParam, Keyframe[]][]) {
    if (!keys.length) continue;
    let lane = keys.map((k) => ({ ...k, t: Math.min(toMs, Math.max(0, k.t * scale)) }));
    // about the same length (region edges are no whole ms): the steps stay where they are
    const sameLength = Math.abs(toMs - fromMs) < 5;
    if (isSteppedParam(param) && !sameLength && beatMs && beatMs > 0) {
      // a step on the region's end would never play: it goes on the last beat before it
      const lastBeat = beats?.at(-1) ?? Math.max(0, Math.floor((toMs - 1) / beatMs) * beatMs);
      const onBeat = (t: number) =>
        beats?.reduce((a, b) => (Math.abs(b - t) < Math.abs(a - t) ? b : a)) ??
        Math.round(t / beatMs) * beatMs;
      lane = lane.map((k) => ({ ...k, t: Math.min(lastBeat, onBeat(k.t)) }));
      lane = lane.filter((k, i) => lane[i + 1]?.t !== k.t);
    }
    out[param] = lane;
  }
  return out;
}

/** What a look adapts to where it is put. */
export interface LookTarget {
  /** The strip's effect list (index = effect number). */
  effects: readonly string[];
  /** The song's main and accent color; null: the look keeps its colors. */
  palette: [Rgb, Rgb] | null;
  grid: SongGrid;
}

/**
 * `region` with a saved look: the look's effect (by its name on the strip),
 * settings and curves, in the song's colors, fitted to the region.
 * The region keeps its place, name and layer. Null when the strip doesn't have
 * the look's effect.
 */
export function applyLook(look: SavedLook, region: Region, target: LookTarget): Region | null {
  const fx = target.effects.indexOf(look.effectName);
  if (fx < 0) return null;
  const lengthMs = region.endMs - region.startMs;
  const bpm = bpmOver(target.grid, region);
  const beatMs = bpm ? 60000 / bpm : undefined;
  const { tempo, beatTimesMs } = target.grid;
  // the region's start counts as a beat, as it does with one tempo
  const beats =
    beatMs && tempo && tempoChanges(tempo, region.startMs, region.endMs).length
      ? [
          0,
          ...beatTimesMs
            .map((b) => b - region.startMs)
            .filter((t) => t > beatMs / 4 && t <= lengthMs - 1)
        ]
      : undefined;
  const col = look.effect.col.map((c) =>
    recolor(c, look.palette, target.palette)
  ) as WledEffect["col"];
  const fitted = alignToBars(
    fitPeriod(
      {
        ...look.effect,
        fx,
        fxName: look.effectName,
        col,
        // the phase is worked out for this region (alignToBars) when the look has one
        phase: look.effect.phase === undefined ? undefined : 0,
        startCycle: undefined,
        // darkening is for upper layers only
        blend: region.layer ? look.effect.blend : undefined
      },
      lengthMs,
      bpm
    ),
    region.startMs,
    target.grid.beatTimesMs,
    target.grid.firstBarMs
  );
  const automation =
    look.automation &&
    (Object.fromEntries(
      Object.entries(
        stretchAutomation(look.automation, look.lengthMs, lengthMs, beatMs, beats)
      ).map(([param, keys]) => [
        param,
        keys.map((k) =>
          Array.isArray(k.v) ? { ...k, v: recolor(k.v, look.palette, target.palette) } : k
        )
      ])
    ) as Automation);
  // undefined fields left out: the region is compared and stored as plain data
  const effect = Object.fromEntries(
    Object.entries(fitted).filter(([, v]) => v !== undefined)
  ) as WledEffect;
  const { automation: _old, ...rest } = region;
  return automation && Object.keys(automation).length
    ? { ...rest, effect, automation }
    : { ...rest, effect };
}

/** Order of the kinds in the bank, and the heading of each ("any" last). */
export const LOOK_KINDS = ["drop", "build", "calm", null] as const;

/**
 * The looks as the bank lists them (by kind: drop, build, calm, any; in each the
 * order they were saved in). The first nine have the number keys 1–9.
 */
export function orderedLooks(looks: readonly SavedLook[]): SavedLook[] {
  return LOOK_KINDS.flatMap((kind) => looks.filter((l) => (l.kind ?? null) === kind));
}
