import type { Region as LedRegion, WledCatalog } from "@backend/nest/features/led/led.types";
import { canRenderInApp } from "./fest-render";

/**
 * Why a region's effect may not look in the app as it does on the strip:
 * - `missing`: the effect the region was made with isn't on the device; its number
 *   now holds another effect, which the strip plays instead
 * - `noPreview`: a festival_fx effect the app has no renderer for (the strip runs
 *   other firmware than the app was built with)
 */
export type EffectIssue =
  | { kind: "missing"; expected: string; onDevice: string }
  | { kind: "noPreview"; onDevice: string };

/** The issue with a region's effect on its device, or null (also while the catalog is loading). */
export function effectIssue(
  region: Pick<LedRegion, "effect">,
  catalog: Pick<WledCatalog, "effects"> | undefined
): EffectIssue | null {
  const onDevice = catalog?.effects[region.effect.fx];
  if (!onDevice) return null;
  const expected = region.effect.fxName;
  // withEffectName moves a region to its effect's new number when the device has it,
  // so a differing name here means the device doesn't have it at all
  if (expected && expected !== onDevice) return { kind: "missing", expected, onDevice };
  if (!canRenderInApp(onDevice)) return { kind: "noPreview", onDevice };
  return null;
}

/** An effect name as shown ("Fest " left out, as in the effect picker). */
const short = (name: string) => name.replace(/^Fest /, "");

/** One-line explanation of an issue, for tooltips and inline notes. */
export function effectIssueText(issue: EffectIssue): string {
  return issue.kind === "missing"
    ? `The strip has no "${short(issue.expected)}": it plays "${short(issue.onDevice)}" in that slot. Flash the firmware built from this repo.`
    : `No app preview for "${short(issue.onDevice)}": the strip runs other firmware than the app knows. Flash the firmware built from this repo.`;
}
