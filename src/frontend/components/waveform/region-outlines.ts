import type WaveSurfer from "wavesurfer.js";
import type RegionsPlugin from "wavesurfer.js/dist/plugins/regions.js";
import type { Region } from "wavesurfer.js/dist/plugins/regions.js";
import { useWavesurferStore } from "../../store/wavesurfer.store";
import type { readThemeColors } from "../../utils/theme";
import {
  labelRegion,
  layoutRows,
  paintHead,
  paintLinks,
  REGION_SEAM,
  regionColor
} from "./region-look";

/**
 * How the regions look as they are edited and selected: names, rows, tints, the outline of a
 * link group and the frame of a region group.
 */
export function regionOutlines(
  ws: WaveSurfer,
  regionsPlugin: RegionsPlugin,
  getTheme: () => ReturnType<typeof readThemeColors>,
  isBoxDrawn: () => boolean
) {
  const highlightRegion = (region: Region | null, selected: boolean) => {
    if (!region?.element) return;
    region.setOptions({ color: regionColor(region.id, selected) });
    paintHead(region, selected);
    region.element.style.boxShadow = selected
      ? `inset 0 0 0 2px ${getTheme().regionRing}`
      : REGION_SEAM;
    region.element.dataset.selected = selected ? "1" : "";
  };

  /** The link group being pointed at (null: the selected region's is outlined). */
  let shownGroup: string | null = null;
  /** The region group (groupId) under the pointer (null: the selected region's is framed). */
  let hoverGroup: string | null = null;
  // one dashed frame around a region group's members, in the wrapper so it scrolls with them
  const groupFrame = document.createElement("div");
  Object.assign(groupFrame.style, {
    position: "absolute",
    display: "none",
    pointerEvents: "none",
    zIndex: "4",
    borderRadius: "3px",
    border: "2px dashed"
  });
  groupFrame.dataset.groupFrame = "1";
  ws.getWrapper().appendChild(groupFrame);
  const paintGroupFrame = () => {
    const { ledRegions, selectedRegion } = useWavesurferStore.getState();
    const groupId =
      hoverGroup ?? (selectedRegion ? ledRegions[selectedRegion.id]?.groupId : undefined);
    const members = groupId
      ? regionsPlugin.getRegions().filter((r) => ledRegions[r.id]?.groupId === groupId)
      : [];
    const rects = members.flatMap((r) => (r.element ? [r.element.getBoundingClientRect()] : []));
    if (rects.length < 2) {
      groupFrame.style.display = "none";
      return;
    }
    const wrap = ws.getWrapper().getBoundingClientRect();
    const pad = 3;
    const left = Math.min(...rects.map((b) => b.left)) - wrap.left - pad;
    const top = Math.min(...rects.map((b) => b.top)) - wrap.top - pad;
    const right = Math.max(...rects.map((b) => b.right)) - wrap.left + pad;
    Object.assign(groupFrame.style, {
      display: "block",
      borderColor: getTheme().regionRing,
      left: `${left}px`,
      top: `${Math.max(0, top)}px`,
      // not past the song's end: that would make the timeline longer
      width: `${Math.min(wrap.width, right) - left}px`,
      height: `${Math.min(wrap.height, Math.max(...rects.map((b) => b.bottom)) - wrap.top + pad) - Math.max(0, top)}px`
    });
  };
  // after a zoom or a window resize (fully zoomed out: regions refit to the new width)
  // the regions are laid out again in the next frame
  ws.on("zoom", () => requestAnimationFrame(paintGroupFrame));
  ws.on("resize", () => requestAnimationFrame(paintGroupFrame));
  const refreshLinks = () => {
    // with several regions selected, a hover outline would look like more of the selection
    const several = useWavesurferStore.getState().selectedIds.length > 1;
    paintLinks(regionsPlugin.getRegions(), several ? null : shownGroup);
    paintGroupFrame();
  };

  /** Outlines the link group of the region under the pointer (null: the selected one's). */
  const showGroupOf = (regionId: string | null) => {
    const data = regionId ? useWavesurferStore.getState().ledRegions[regionId] : undefined;
    const hovered = data?.groupId ?? null;
    if (hovered !== hoverGroup) {
      hoverGroup = hovered;
      paintGroupFrame();
    }
    // not while a selection box is drawn over the regions
    const next = data && !isBoxDrawn() ? (data.parentId ?? data.id) : null;
    if (next === shownGroup) return;
    shownGroup = next;
    refreshLinks();
  };

  const layoutRegionRows = () => layoutRows(regionsPlugin.getRegions());

  // Keep region names and effects on the waveform in sync with edits (inspector, new regions).
  const unsubscribeLabels = useWavesurferStore.subscribe((state, prev) => {
    if (state.ledRegions === prev.ledRegions) return;
    layoutRegionRows();
    for (const region of regionsPlugin.getRegions()) {
      const now = state.ledRegions[region.id];
      const before = prev.ledRegions[region.id];
      if (
        now?.label !== before?.label ||
        now?.effect.fx !== before?.effect.fx ||
        now?.effect.fxName !== before?.effect.fxName ||
        now?.hidden !== before?.hidden ||
        // the hover text gives the length and times
        now?.startMs !== before?.startMs ||
        now?.endMs !== before?.endMs
      )
        labelRegion(region, now);
    }
    refreshLinks();
  });

  const unsubscribeSelection = useWavesurferStore.subscribe((state, prev) => {
    const selection = state.selectedIds !== prev.selectedIds;
    if (!selection && state.ledRegions === prev.ledRegions) return;
    // tints follow the lights' color (and the selection): recolor when either changes
    for (const region of regionsPlugin.getRegions()) {
      const selected = state.selectedIds.includes(region.id);
      if (region.color !== regionColor(region.id, selected)) highlightRegion(region, selected);
    }
    // the selected region's link group stays outlined
    if (selection) refreshLinks();
  });

  return {
    highlightRegion,
    paintGroupFrame,
    refreshLinks,
    showGroupOf,
    layoutRegionRows,
    dispose: () => {
      unsubscribeSelection();
      unsubscribeLabels();
    }
  };
}
