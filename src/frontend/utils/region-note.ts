import type { Region as LedRegion, Rgb } from "@backend/nest/features/led/led.types";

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
}

const hex = (c: Rgb) => `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;

/**
 * A note about one region with everything needed to act on it without asking:
 * song, region, place, effect and its settings, curves, the generator's reason.
 * Copied to the clipboard and pasted into the Claude chat.
 */
export function regionNoteMessage(region: LedRegion, note: string, ctx: RegionNoteContext): string {
  const e = region.effect;
  const settings = (["sx", "ix", "c1", "c2", "c3", "pal", "bri", "dir"] as const)
    .filter((k) => e[k] !== undefined)
    .map((k) => `${k} ${e[k]}`);
  if (e.period !== undefined) settings.unshift(`period ${e.period} beats`);
  const options = (["o1", "o2", "o3"] as const).filter((k) => e[k]);
  const lanes = Object.keys(region.automation ?? {});
  return [
    "LEDroom region note",
    `Song ${region.songId} · region ${region.id} "${region.label}" · layer ${(region.layer ?? 0) + 1}` +
      ` · ${ctx.span}`,
    region.parentId &&
      `Linked copy of ${region.parentId}${ctx.originalLabel ? ` ("${ctx.originalLabel}")` : ""}`,
    `Effect: ${ctx.effectName ?? e.fxName ?? `fx ${e.fx}`} · ${[...settings, ...options].join(", ")}` +
      ` · colors ${e.col.map(hex).join(" ")}`,
    lanes.length > 0 && `Curves: ${lanes.join(", ")}`,
    region.hidden && "Hidden (eye off): plays nothing",
    ctx.why && `Generator: ${ctx.why}`,
    "",
    `Note: ${note.trim()}`
  ]
    .filter((line) => line !== false && line !== undefined && line !== null)
    .join("\n");
}
