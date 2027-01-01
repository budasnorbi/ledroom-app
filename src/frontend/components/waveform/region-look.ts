import type { Region as LedRegion, Rgb } from "@backend/nest/features/led/led.types";
import { saveFailed } from "@render/utils/save-failed";
import { trpcClient } from "@render/utils/trpc";
import { showCatalog } from "../../utils/show-device";
import type { Region } from "wavesurfer.js/dist/plugins/regions.js";
import { useWavesurferStore } from "../../store/wavesurfer.store";
import { effectIssue, effectIssueText } from "../../utils/effect-status";
import { regionSpanText } from "../../utils/region-span";

/** Width of the region resize handles; the plugin default (6px) is hard to grab. */
const HANDLE_WIDTH = "10px";

/** Height of the strip with a region's name, and of the line in its light's color under it (px). */
const HEAD_PX = 20;
const HEAD_LINE_PX = 3;
const NO_COLOR = "140, 142, 148";

/**
 * The color a region's lights have: its brightest one (a curve's: at its start), at full
 * strength, so a dimmed blue still reads as blue. "r, g, b", or null for black.
 */
const lightColor = (region: LedRegion | undefined): string | null => {
  if (!region) return null;
  const colors = region.effect.col.map(
    (rgb, i) => (region.automation?.[`col${i}` as "col0"]?.[0]?.v as Rgb | undefined) ?? rgb
  );
  const [color] = colors.toSorted((a, b) => Math.max(...b) - Math.max(...a));
  const peak = Math.max(...color);
  return peak ? color.map((c) => Math.round((c * 255) / peak)).join(", ") : null;
};

/** Region tint over the waveform, in the color of its lights. */
export const regionColor = (id: string, selected = false) => {
  const light = lightColor(useWavesurferStore.getState().ledRegions[id]);
  return `rgba(${light ?? NO_COLOR}, ${selected ? 0.42 : 0.2})`;
};

/** The strip a region's name is on: lilac over a line in its light's color, filled with it when selected. */
export const paintHead = (region: Region, selected: boolean) => {
  if (!region.element) return;
  const light = lightColor(useWavesurferStore.getState().ledRegions[region.id]) ?? NO_COLOR;
  const head = selected ? `rgb(${light})` : "var(--region-head)";
  region.element.style.backgroundImage =
    `linear-gradient(${head} 0 ${HEAD_PX}px, rgb(${light}) ${HEAD_PX}px ${HEAD_PX + HEAD_LINE_PX}px, ` +
    `transparent ${HEAD_PX + HEAD_LINE_PX}px)`;
  const [r, g, b] = light.split(",").map(Number);
  // dark text on light colors, white on dark ones
  const text = r * 0.299 + g * 0.587 + b * 0.114 > 120 ? "#111214" : "#ffffff";
  region.element.style.setProperty("--region-text", selected ? text : "var(--foreground)");
};

/** Thin line at a region's start: neighbours with the same effect share a color. */
export const REGION_SEAM = "inset 1px 0 0 var(--background)";

/**
 * Region name on the waveform, followed by its effect's name (when known) in a lighter
 * weight; `warning` (an effect issue) marks the effect in red. `title` = the full
 * description shown on hover (labels of narrow regions are cut off).
 */
const showLabel = (
  region: Region,
  label: string | undefined,
  effect?: string,
  { title, warning }: { title?: string; warning?: string } = {}
) => {
  if (region.element) region.element.title = title ?? "";
  if (!label) return region.setContent("");
  const el = document.createElement("div");
  el.textContent = label;
  if (effect) {
    const fx = document.createElement("span");
    fx.textContent = ` · ${warning ? "⚠ " : ""}${effect}`;
    fx.style.fontWeight = "400";
    if (warning) fx.style.color = "var(--destructive)";
    else fx.style.opacity = "0.75";
    el.append(fx);
  }
  Object.assign(el.style, {
    // As wide as the text (at most the region): the plugin pushes labels whose boxes
    // overlap an earlier region's label down, and a full-width box always touched
    // the neighbour's.
    display: "inline-block",
    // a region that starts left of the view keeps its name at the view's edge
    position: "sticky",
    left: "0",
    maxWidth: "100%",
    boxSizing: "border-box",
    padding: "0 6px",
    lineHeight: `${HEAD_PX}px`,
    fontSize: "11px",
    fontWeight: "600",
    color: "var(--region-text, var(--foreground))",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    pointerEvents: "none"
  });
  region.setContent(el);
};

export const styleHandles = (region: Region) => {
  region.element?.querySelectorAll<HTMLElement>('[part*="region-handle"]').forEach((handle) => {
    // at most a quarter of the region each, so a narrow (zoomed out) region keeps a middle to move it by
    handle.style.width = `min(${HANDLE_WIDTH}, 25%)`;
    // Invisible edge lines; the handle keeps its width, so the edges stay grabbable.
    handle.style.borderColor = "transparent";
  });
};

/** Name of a region's effect from the show device's catalog ("Fest " left out, as in the picker). */
const effectName = (data: LedRegion) =>
  showCatalog()?.effects[data.effect.fx]?.replace(/^Fest /, "");

// lucide's eye and eye-off icons (this is plain DOM, not React)
const SVG = (paths: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const EYE = SVG(
  '<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>'
);
const EYE_OFF = SVG(
  '<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/>'
);

/** Eye off: the region plays nothing (strip and preview) but stays in the show; saved at once. */
const toggleHidden = (id: string) => {
  const store = useWavesurferStore.getState();
  const region = store.ledRegions[id];
  if (!region) return;
  const next = { ...region, hidden: region.hidden ? undefined : true };
  store.setLedRegion(next);
  trpcClient.ledUpsertRegion.mutate(next).catch(saveFailed);
};

/** The eye covers the region's name: shown on hover or focus, always on a hidden region. */
const revealEye = (el: HTMLElement, eye: HTMLElement) => {
  const shown =
    eye.getAttribute("aria-pressed") === "true" ||
    el.matches(":hover") ||
    eye.matches(":focus-visible");
  eye.style.opacity = shown ? "1" : "0";
};

/** The eye button in the region's top right corner; a hidden region is faded out. */
const showEye = (region: Region, data: LedRegion) => {
  const el = region.element;
  if (!el) return;
  let eye = el.querySelector<HTMLButtonElement>("[data-region-eye]");
  if (!eye) {
    eye = document.createElement("button");
    eye.type = "button";
    eye.dataset.regionEye = "1";
    Object.assign(eye.style, {
      position: "absolute",
      top: "3px",
      right: `calc(${HANDLE_WIDTH} + 2px)`,
      zIndex: "4",
      display: "flex",
      padding: "2px",
      border: "none",
      borderRadius: "4px",
      background: "color-mix(in oklab, var(--background) 70%, transparent)",
      color: "var(--foreground)",
      cursor: "pointer"
    });
    // the region must not start a drag, select or seek from a click on its eye
    for (const type of ["pointerdown", "mousedown", "dblclick", "contextmenu"])
      eye.addEventListener(type, (e) => e.stopPropagation());
    eye.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleHidden(region.id);
    });
    const button = eye;
    for (const type of ["mouseenter", "mouseleave", "focusin", "focusout"])
      el.addEventListener(type, () => revealEye(el, button));
    el.append(eye);
  }
  eye.innerHTML = data.hidden ? EYE_OFF : EYE;
  const label = data.hidden ? "Show region (plays again)" : "Hide region (plays nothing)";
  eye.title = label;
  eye.setAttribute("aria-label", label);
  eye.setAttribute("aria-pressed", String(!!data.hidden));
  revealEye(el, eye);
  el.style.opacity = data.hidden ? "0.35" : "";
};

/** The region's name and effect on the waveform, its times and effect issue on hover. */
export const labelRegion = (region: Region, data: LedRegion | undefined) => {
  if (!data) return showLabel(region, undefined);
  showEye(region, data);
  const effect = effectName(data);
  const issue = effectIssue(data, showCatalog());
  const warning = issue ? effectIssueText(issue) : undefined;
  const title = [
    [data.label, effect].filter(Boolean).join(" · "),
    regionSpanText(data, useWavesurferStore.getState().barTimesMs),
    data.hidden && "Hidden: plays nothing",
    warning && `⚠ ${warning}`
  ]
    .filter(Boolean)
    .join("\n");
  showLabel(region, data.label, effect, { title, warning });
};

/**
 * Regions on higher layers (blended over the base on the strip) get rows of
 * their own, so overlapping regions all stay visible: the base layer on top,
 * each layer below it. Without layers a region takes the full height.
 */
export const layoutRows = (regions: Region[]) => {
  const { ledRegions } = useWavesurferStore.getState();
  const rows = 1 + Math.max(0, ...Object.values(ledRegions).map((r) => r.layer ?? 0));
  for (const region of regions) {
    if (!region.element) continue;
    const layer = ledRegions[region.id]?.layer ?? 0;
    region.element.style.top = `${(layer / rows) * 100}%`;
    region.element.style.height = `${100 / rows}%`;
    region.element.dataset.layer = String(layer);
  }
};

/**
 * Link groups (an original and its linked copies) by the original's id: a
 * letter (A, B, … by the originals' order in the song) and a color each.
 */
const linkGroups = () => {
  const regions = Object.values(useWavesurferStore.getState().ledRegions);
  const originals = [...new Set(regions.flatMap((r) => (r.parentId ? [r.parentId] : [])))]
    .map((id) => useWavesurferStore.getState().ledRegions[id])
    .filter((r): r is LedRegion => !!r)
    .sort((a, b) => a.startMs - b.startMs);
  return new Map(
    originals.map((r, i) => [
      r.id,
      {
        letter: i < 26 ? String.fromCharCode(65 + i) : String(i + 1),
        // golden-angle hues: neighbouring groups get far-apart colors
        color: `hsl(${Math.round((i * 137.5 + 50) % 360)} 85% 55%)`
      }
    ])
  );
};

/**
 * Shows each region's link group: a tag with the group's letter (filled on the
 * original, outlined on its copies), a stripe in the group's color along the
 * region's bottom (solid on the original, dashed on the copies). Regions of
 * `shownGroup` (the group under the pointer), else of the selected region's group,
 * get an outline, so which regions belong together shows at a glance.
 */
export const paintLinks = (regions: Region[], shownGroup: string | null) => {
  const groups = linkGroups();
  const { ledRegions, selectedRegion } = useWavesurferStore.getState();
  const selected = selectedRegion ? ledRegions[selectedRegion.id] : undefined;
  const focus = shownGroup ?? (selected ? (selected.parentId ?? selected.id) : null);
  for (const region of regions) {
    const el = region.element;
    const data = ledRegions[region.id];
    if (!el) continue;
    const groupId = data?.parentId ?? (data && groups.has(data.id) ? data.id : null);
    const group = groupId ? groups.get(groupId) : undefined;
    const original = !!group && !data?.parentId;

    let tag = el.querySelector<HTMLElement>("[data-link-tag]");
    if (!group) tag?.remove();
    else {
      if (!tag) {
        tag = document.createElement("div");
        tag.dataset.linkTag = "1";
        Object.assign(tag.style, {
          position: "absolute",
          left: `calc(${HANDLE_WIDTH} + 2px)`,
          bottom: "6px",
          zIndex: "3",
          minWidth: "16px",
          height: "16px",
          padding: "0 4px",
          boxSizing: "border-box",
          borderRadius: "8px",
          font: "700 10px/16px sans-serif",
          textAlign: "center",
          pointerEvents: "none"
        });
        el.append(tag);
      }
      tag.textContent = original ? group.letter : `${group.letter}↩`;
      tag.style.background = original ? group.color : "var(--background)";
      tag.style.color = original ? "#000" : group.color;
      tag.style.boxShadow = original ? "" : `inset 0 0 0 1.5px ${group.color}`;
    }

    let stripe = el.querySelector<HTMLElement>("[data-link-stripe]");
    if (!group) stripe?.remove();
    else {
      if (!stripe) {
        stripe = document.createElement("div");
        stripe.dataset.linkStripe = "1";
        Object.assign(stripe.style, {
          position: "absolute",
          left: "0",
          right: "0",
          bottom: "0",
          height: "3px",
          zIndex: "2",
          pointerEvents: "none"
        });
        el.append(stripe);
      }
      stripe.style.background = original
        ? group.color
        : `repeating-linear-gradient(90deg, ${group.color} 0 6px, transparent 6px 10px)`;
    }

    el.style.outline = group && groupId === focus ? `2px dashed ${group.color}` : "";
    el.style.outlineOffset = "-2px";
  }
};
