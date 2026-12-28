import type { Region as LedRegion } from "@backend/nest/features/led/led.types";
import { saveFailed } from "@render/utils/save-failed";
import { trpcClient } from "@render/utils/trpc";
import { showCatalog } from "../../utils/show-device";
import type { Region } from "wavesurfer.js/dist/plugins/regions.js";
import { useWavesurferStore } from "../../store/wavesurfer.store";
import { effectIssue, effectIssueText } from "../../utils/effect-status";
import { regionSpanText } from "../../utils/region-span";

/** Width of the region resize handles; the plugin default (6px) is hard to grab. */
const HANDLE_WIDTH = "10px";

/** Region tints: neighbours in the list are far apart, so a show's first effects differ the most. */
const EFFECT_COLORS = [
  "350, 90%, 60%", // red
  "170, 85%, 45%", // teal
  "42, 95%, 55%", // amber
  "270, 85%, 68%", // violet
  "120, 60%, 50%", // green
  "318, 85%, 62%", // pink
  "20, 90%, 52%", // orange
  "195, 95%, 60%", // cyan
  "75, 80%, 50%", // lime
  "235, 85%, 70%", // indigo
  "295, 60%, 45%", // plum
  "150, 55%, 72%" // mint
];

/** Colors given out so far in the open song: kept while editing, so moving a region recolors nothing. */
let given = { songId: "", byEffect: new Map<number, string>() };

/** Region tint: one color per effect, handed out in the order the effects first play in the song. */
export const regionColor = (id: string, selected = false) => {
  const { ledRegions } = useWavesurferStore.getState();
  const region = ledRegions[id];
  const alpha = selected ? 0.65 : 0.4;
  // not stored yet (being drawn)
  if (!region) return `hsla(215, 15%, 60%, ${alpha})`;
  if (given.songId !== region.songId) given = { songId: region.songId, byEffect: new Map() };
  if (!given.byEffect.has(region.effect.fx)) {
    for (const r of Object.values(ledRegions).sort((a, b) => a.startMs - b.startMs))
      if (!given.byEffect.has(r.effect.fx))
        given.byEffect.set(r.effect.fx, EFFECT_COLORS[given.byEffect.size % EFFECT_COLORS.length]);
  }
  return `hsla(${given.byEffect.get(region.effect.fx)}, ${alpha})`;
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
    padding: "6px 6px 2px",
    fontSize: "11px",
    fontWeight: "600",
    color: "var(--foreground)",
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
