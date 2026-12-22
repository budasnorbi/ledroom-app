import type { Region as LedRegion } from "@backend/nest/features/led/led.types";
import { queryClient, trpc, trpcClient } from "@render/utils/trpc";
import type { Region } from "wavesurfer.js/dist/plugins/regions.js";
import { useWavesurferStore } from "../../store/wavesurfer.store";
import { effectIssue, effectIssueText } from "../../utils/effect-status";
import { regionSpanText } from "../../utils/region-span";
import { energyBetween } from "../../utils/song-structure";

/** Width of the region resize handles; the plugin default (6px) is hard to grab. */
const HANDLE_WIDTH = "10px";

/** Region energy shown as calm blue (at or below the first value) to red (at or above the second). */
const ENERGY_HUE_RANGE: [number, number] = [0.3, 0.9];
const CALM_HUE = 230;

/**
 * Region tint from the energy of the music under it: blue for calm parts over
 * green and yellow to red for the loudest. Until the song's audio is analysed,
 * a stable hue from the region id.
 */
export const regionColor = (id: string, selected = false) => {
  const { ledRegions, songEnergy } = useWavesurferStore.getState();
  const region = ledRegions[id];
  const energy =
    region && songEnergy
      ? energyBetween(songEnergy.beatMs, songEnergy.energy, region.startMs, region.endMs)
      : null;
  let h = 0;
  if (energy !== null) {
    const [low, high] = ENERGY_HUE_RANGE;
    h = CALM_HUE * (1 - Math.max(0, Math.min(1, (energy - low) / (high - low))));
  } else for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `hsla(${h}, 75%, 55%, ${selected ? 0.5 : 0.3})`;
};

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

/** Name of a region's effect from its device's catalog ("Fest " left out, as in the picker). */
const effectName = (data: LedRegion) =>
  queryClient
    .getQueryData(trpc.wledGetCatalog.queryKey({ deviceId: data.deviceId }))
    ?.effects[data.effect.fx]?.replace(/^Fest /, "");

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
  trpcClient.ledUpsertRegion.mutate(next).catch((error) => console.error(error));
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
    el.append(eye);
  }
  eye.innerHTML = data.hidden ? EYE_OFF : EYE;
  const label = data.hidden ? "Show region (plays again)" : "Hide region (plays nothing)";
  eye.title = label;
  eye.setAttribute("aria-label", label);
  eye.setAttribute("aria-pressed", String(!!data.hidden));
  el.style.opacity = data.hidden ? "0.35" : "";
};

/** The region's name and effect on the waveform, its times and effect issue on hover. */
export const labelRegion = (region: Region, data: LedRegion | undefined) => {
  if (!data) return showLabel(region, undefined);
  showEye(region, data);
  const effect = effectName(data);
  const issue = effectIssue(
    data,
    queryClient.getQueryData(trpc.wledGetCatalog.queryKey({ deviceId: data.deviceId }))
  );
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
