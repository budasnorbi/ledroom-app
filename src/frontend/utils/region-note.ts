import type { Region as LedRegion, Rgb } from "@backend/nest/features/led/led.types";
import { formatSongTime } from "./region-span";

/** What the region editor knows around a region, for a note to Claude. */
export interface RegionNoteContext {
  /** Length in bars and times, e.g. "4 bars · 1:02.3–1:09.8" (regionSpanText). */
  span: string;
  /** The effect's name on the strip ("Fest " left out), when known. */
  effectName?: string;
  /** The linked copy's original's name. */
  originalLabel?: string;
  /** Why the show generator made the region look like this (tools/show-gen reasons). */
  why?: string;
  /** Song time of the playhead when the note was sent (ms). */
  atMs?: number;
  /** The other regions on air on the same strip at `atMs` (any layer), with their effect names. */
  onAir?: { region: LedRegion; effectName?: string }[];
}

const hex = (c: Rgb) => `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;

/** A region's effect, its settings and colors on one line. */
function effectText(region: LedRegion, effectName: string | undefined): string {
  const e = region.effect;
  const settings = (["sx", "ix", "c1", "c2", "c3", "pal", "bri", "dir"] as const)
    .filter((k) => e[k] !== undefined)
    .map((k) => `${k} ${e[k]}`);
  if (e.period !== undefined) settings.unshift(`period ${e.period} beats`);
  const options = (["o1", "o2", "o3"] as const).filter((k) => e[k]);
  return (
    `${effectName ?? e.fxName ?? `fx ${e.fx}`} · ${[...settings, ...options].join(", ")}` +
    ` · colors ${e.col.map(hex).join(" ")}`
  );
}

/** One region on air at the playhead, on one line. */
function onAirLine({ region: r, effectName }: { region: LedRegion; effectName?: string }): string {
  const lanes = Object.keys(r.automation ?? {});
  return (
    `- layer ${(r.layer ?? 0) + 1} · region ${r.id} "${r.label}" · ${formatSongTime(r.startMs)}–${formatSongTime(r.endMs)}` +
    ` · ${effectText(r, effectName)}` +
    (lanes.length > 0 ? ` · curves ${lanes.join(", ")}` : "") +
    (r.hidden ? " · hidden" : "")
  );
}

/**
 * A note about one region with everything needed to act on it without asking:
 * song, region, place, effect and its settings, curves, the generator's reason.
 * Copied to the clipboard and pasted into the Claude chat.
 */
export function regionNoteMessage(region: LedRegion, note: string, ctx: RegionNoteContext): string {
  const lanes = Object.keys(region.automation ?? {});
  const at = ctx.atMs;
  const inside = at !== undefined && at >= region.startMs && at < region.endMs;
  const onAir = [...(ctx.onAir ?? [])].sort((a, b) => (a.region.layer ?? 0) - (b.region.layer ?? 0));
  return [
    "LEDroom region note",
    `Song ${region.songId} · region ${region.id} "${region.label}" · layer ${(region.layer ?? 0) + 1}` +
      ` · ${ctx.span}`,
    region.parentId &&
      `Linked copy of ${region.parentId}${ctx.originalLabel ? ` ("${ctx.originalLabel}")` : ""}`,
    `Effect: ${effectText(region, ctx.effectName)}`,
    lanes.length > 0 && `Curves: ${lanes.join(", ")}`,
    region.hidden && "Hidden (eye off): plays nothing",
    ctx.why && `Generator: ${ctx.why}`,
    at !== undefined &&
      `Playhead ${formatSongTime(at)} (${inside ? "inside" : "outside"} this region)` +
        (onAir.length ? `, also on air then:` : `, nothing else on air then`),
    ...onAir.map(onAirLine),
    "",
    `Note: ${note.trim()}`
  ]
    .filter((line) => line !== false && line !== undefined && line !== null)
    .join("\n");
}
