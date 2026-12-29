import { useMutation } from "@tanstack/react-query";
import {
  isColorParam,
  isSteppedParam,
  roundAutomation
} from "@backend/nest/features/led/automation";
import type {
  Automation,
  AutomationParam,
  Keyframe,
  Region as LedRegion
} from "@backend/nest/features/led/led.types";
import { trpc } from "@render/utils/trpc";
import { FC, useEffect, useRef, useState } from "react";
import type WaveSurfer from "wavesurfer.js";
import { toast } from "sonner";
import { undoOfEdit } from "../../utils/region-history";
import { regionsOf, useWavesurferStore } from "../../store/wavesurfer.store";
import { useShowCatalog } from "../../utils/show-device";
import { useTimelineView } from "../../utils/timeline-view";
import { previewRegion } from "../../utils/preview-anchor";
import { ColorPopover, ColorTarget } from "./ColorPopover";
import { anchored, snapGrid, snapTo, subdivide } from "./curve-keys";
import { ALL_PARAMS, baseValue, effectParams, formatValue, laneScale } from "./lane-params";
import { takesMusic } from "./music-curve";
import { InfoTip } from "../ui/info-tip";
import { MusicCurvePopover } from "./MusicCurvePopover";
import { RegionCurve, RegionPart } from "./RegionCurve";

/** Delay before a curve edit is saved, so drags don't flood the backend. */
const SAVE_DEBOUNCE_MS = 150;
/** Snap steps per beat (4: quarter beats). */
const BEAT_PARTS = 4;
/** Quarter beats closer than this (px) are too dense to aim at: points snap to beats. */
const MIN_SNAP_SPACING_PX = 8;

/**
 * Curve lanes ("automation") under the waveform, aligned with its zoom and scroll:
 * one lane per parameter of the selected region's effect, showing only that
 * region's curves (edited there, see RegionCurve).
 */
export const AutomationLanes: FC = () => {
  const {
    regionsPlugin,
    selectedRegion,
    setSelectedRegion,
    ledRegions,
    setLedRegion,
    beatTimesMs,
    barTimesMs
  } = useWavesurferStore();
  const upsert = useMutation(trpc.ledUpsertRegion.mutationOptions());

  // catalogs of every device the regions use: effect names, fxdata (parameters)
  const regions = Object.values(ledRegions).sort((a, b) => a.startMs - b.startMs);
  const catalog = useShowCatalog().data;
  const view = useTimelineView();

  // one pending save per region, so editing several regions quickly loses nothing; they
  // still run after the lanes are closed (the last edit before another song)
  const saveTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  // the clicked curve point (arrow keys move it); a press anywhere else lets it go
  const [point, setPoint] = useState<SelectedPoint | null>(null);
  useEffect(() => {
    if (!point) return;
    const onDown = (e: PointerEvent) => {
      if (!(e.target as Element).closest?.("[data-point]")) setPoint(null);
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => window.removeEventListener("pointerdown", onDown, true);
  }, [point]);

  // shown while playing too: the curves are watched and edited along with the music
  if (!view || regions.length === 0) return null;
  const { ws, width, toX, toSongMs } = view;
  const selectedId = selectedRegion?.id ?? null;

  const select = (id: string) => {
    if (id === selectedId) return;
    const wsRegion = regionsPlugin?.getRegions().find((r) => r.id === id);
    if (wsRegion) setSelectedRegion(wsRegion);
  };

  /** Applies an edit at once and saves it (and previews it while paused) shortly after. */
  const update = (id: string, change: (region: LedRegion) => Partial<LedRegion>) => {
    select(id);
    // the region as it is now: delayed edits (color picker) must not bring back older values
    const current = useWavesurferStore.getState().ledRegions[id];
    if (!current) return;
    // a linked copy's curves are its original's (region-links.ts): editing them here
    // unlinks the copy, with the look it shows; undo links it back (history keeps parentId)
    const base: LedRegion = current.parentId ? { ...current, parentId: undefined } : current;
    const next: LedRegion = { ...base, ...change(base) };
    if (next.automation && !Object.keys(next.automation).length) next.automation = undefined;
    if (next.automation) next.automation = roundAutomation(next.automation);
    setLedRegion(next);
    if (current.parentId) {
      const original = useWavesurferStore.getState().ledRegions[current.parentId];
      const undoIt = undoOfEdit();
      toast(
        `Unlinked from "${original?.label ?? "its original"}": this copy has its own curves now`,
        {
          action: {
            label: "Undo",
            onClick: () =>
              void (undoIt() || toast("Other edits came after it: go back with Ctrl+Z"))
          }
        }
      );
    }
    const timers = saveTimers.current;
    clearTimeout(timers.get(id));
    timers.set(
      id,
      setTimeout(() => {
        timers.delete(id);
        // as it is now: other edits may have been saved since
        const now = regionsOf(ws)[id];
        if (!now) return; // deleted meanwhile
        upsert.mutate(now);
        // live preview of the edit while paused (the backend owns the strip while playing)
        const { ws: playerNow, livePreview } = useWavesurferStore.getState();
        if (playerNow === ws && livePreview && !ws.isPlaying()) {
          previewRegion(next);
        }
      }, SAVE_DEBOUNCE_MS)
    );
  };
  /** The region's automation without lane `p`. */
  const without = (r: LedRegion, p: AutomationParam): Automation => {
    const automation = { ...r.automation };
    delete automation[p];
    return automation;
  };

  // parameters (and their names) per region
  const info = new Map(regions.map((r) => [r.id, effectParams(r, catalog)]));
  const curvedIn = (r: LedRegion, p: AutomationParam) => !!r.automation?.[p]?.length;
  const selected = selectedId ? ledRegions[selectedId] : undefined;
  /**
   * A region shows in a lane only when its effect has the parameter: a curve left
   * from an earlier effect (e.g. Speed on a beat-synced one, paced by Period) does
   * nothing and is not shown.
   */
  const shows = (r: LedRegion, p: AutomationParam) => info.get(r.id)!.params.includes(p);
  if (!selected) {
    return (
      <div className="pt-3 pb-1 text-xs text-muted-foreground">
        Select a region to see and edit its curves.
      </div>
    );
  }
  const lanes = ALL_PARAMS.filter((p) => shows(selected, p));

  // quarter beats: the snap grid when zoomed in far enough to aim at them, else beats
  const nearBeats = beatTimesMs.filter(
    (t) => t >= selected.startMs - 2000 && t <= selected.endMs + 2000
  );
  const quarterMs = subdivide(nearBeats, BEAT_PARTS);
  const snapMs = snapGrid(nearBeats, BEAT_PARTS, toSongMs(MIN_SNAP_SPACING_PX) - toSongMs(0));

  const partOf = (region: LedRegion, p: AutomationParam): RegionPart => {
    const lengthMs = region.endMs - region.startMs;
    const curved = curvedIn(region, p);
    const v = baseValue(region, p);
    const stepped = isSteppedParam(p);
    // without a curve: flat at the setting (a staircase: just its first step)
    const keys = curved
      ? anchored(region.automation![p]!, lengthMs, stepped)
      : anchored([{ t: 0, v, bend: 0 }], lengthMs, stepped);
    const gridXs = (times: number[]) =>
      times
        .filter((t) => t >= region.startMs && t <= region.endMs)
        .map(toX)
        .filter((x) => x >= 0 && x <= width);
    const name = info.get(region.id)!.labels[p];
    const valueText = isColorParam(p)
      ? ""
      : curved
        ? `${formatValue(p, keys[0].v as number)} → ${formatValue(p, keys[keys.length - 1].v as number)}`
        : formatValue(p, keys[0].v as number);
    return {
      region,
      keys,
      curved,
      name,
      value: valueText,
      help: info.get(region.id)!.help[p],
      x0: toX(region.startMs),
      x1: toX(region.endMs),
      keyX: (k) => toX(region.startMs + k.t),
      timeAt: (x, free) => {
        const songMs = free ? toSongMs(x) : snapTo(toSongMs(x), snapMs);
        return Math.max(0, Math.min(lengthMs, songMs - region.startMs));
      },
      subXs: gridXs(quarterMs),
      beatXs: gridXs(beatTimesMs),
      barXs: gridXs(barTimesMs),
      beatTimes: snapMs
        .filter((t) => t >= region.startMs && t <= region.endMs)
        .map((t) => t - region.startMs),
      onChange: (next) =>
        update(region.id, (r) => ({ automation: { ...r.automation, [p]: next } })),
      onRemove: () => update(region.id, (r) => ({ automation: without(r, p) })),
      setConstant: (rgb) =>
        update(region.id, (r) => {
          const col = [...r.effect.col] as LedRegion["effect"]["col"];
          col[Number(p.slice(3))] = rgb;
          return { effect: { ...r.effect, col }, automation: without(r, p) };
        })
    };
  };

  return (
    // no text selection: pressing on selected text starts the browser's own drag instead
    <div className="relative flex flex-col select-none">
      <LanePlayhead ws={ws} width={width} />
      {(toX(selected.endMs) < 0 || toX(selected.startMs) > width) && (
        // no height of its own: the lanes stay where they are when the region scrolls in
        <div className="sticky z-10 h-0 -mb-1 text-xs truncate top-3 text-muted-foreground overflow-visible">
          The selected region is out of view: scroll the waveform to it to see its curves.
        </div>
      )}
      {lanes.map((p) => (
        <LaneRow
          key={p}
          param={p}
          width={width}
          parts={[partOf(selected, p)]}
          selectedId={selectedId}
          onSelect={select}
          point={point}
          onPoint={setPoint}
        />
      ))}
    </div>
  );
};

/**
 * The waveform's playhead continued over the lanes (display only: clicks go to the
 * curves under it). Moved every frame from the player's time, without re-rendering.
 */
const LanePlayhead: FC<{ ws: WaveSurfer; width: number }> = ({ ws, width }) => {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let frame = 0;
    const draw = () => {
      frame = requestAnimationFrame(draw);
      const el = ref.current;
      const duration = ws.getDuration();
      if (!el || !duration) return;
      const x = (ws.getCurrentTime() / duration) * ws.getWrapper().scrollWidth - ws.getScroll();
      el.style.display = x < 0 || x > width ? "none" : "block";
      el.style.transform = `translateX(${x}px)`;
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [ws, width]);
  return (
    <div
      ref={ref}
      aria-hidden
      className="pointer-events-none absolute top-0 bottom-0 left-0 z-10 w-px bg-(--playhead)"
    />
  );
};

/** A clicked curve point: which lane, which region, which of its points. */
interface SelectedPoint {
  param: AutomationParam;
  regionId: string;
  index: number;
}

/** The points of a straight line through the keys; a staircase's with its corners. */
const linePoints = (keys: Keyframe[], stepped: boolean): Keyframe[] =>
  stepped ? keys.flatMap((k, i) => (i ? [{ ...k, v: keys[i - 1].v }, k] : [k])) : keys;

/** One parameter lane across the song: every region's part of it, the selected one on top. */
const LaneRow: FC<{
  param: AutomationParam;
  width: number;
  parts: RegionPart[];
  selectedId: string | null;
  onSelect: (regionId: string) => void;
  point: SelectedPoint | null;
  onPoint: (point: SelectedPoint | null) => void;
}> = ({ param, width, parts, selectedId, onSelect, point, onPoint }) => {
  const svgRef = useRef<SVGSVGElement>(null);
  const [colorTarget, setColorTarget] = useState<ColorTarget | null>(null);
  /** The curve from the music being chosen, drawn over the lane. */
  const [offered, setOffered] = useState<Keyframe[] | null>(null);
  const scale = laneScale(param);
  const own = parts.find((part) => part.region.id === selectedId);
  const isSelected = (part: RegionPart) => part.region.id === selectedId;

  return (
    <div className="relative border-t">
      {/* points on the lane's edges draw past it (into the card's padding), not cut in half */}
      <svg ref={svgRef} width={width} height={scale.height} className="block overflow-visible">
        {[...parts]
          .sort((a, b) => Number(isSelected(a)) - Number(isSelected(b)))
          .map((part) => (
            <RegionCurve
              key={part.region.id}
              param={param}
              part={part}
              scale={scale}
              width={width}
              svgRef={svgRef}
              selected={isSelected(part)}
              onSelect={() => onSelect(part.region.id)}
              onPickColor={setColorTarget}
              selectedPoint={
                point?.param === param && point.regionId === part.region.id ? point.index : null
              }
              onSelectPoint={(index) =>
                onPoint(index === null ? null : { param, regionId: part.region.id, index })
              }
            />
          ))}
        {offered && own && !isColorParam(param) && (
          <polyline
            points={linePoints(offered, isSteppedParam(param))
              .map((k) => `${own.keyX(k)},${scale.toY(k.v as number)}`)
              .join(" ")}
            fill="none"
            stroke="var(--primary)"
            strokeWidth={2}
            strokeDasharray="4 3"
            className="pointer-events-none"
          />
        )}
      </svg>
      {/* the lane's name and value, in the column left of the timeline */}
      {own && (
        <div className="absolute top-0 right-full w-(--gutter) pl-3 pr-2 py-1.5 leading-tight">
          <div className="flex items-center gap-1">
            <span className="truncate" title={own.name}>
              {own.name}
            </span>
            {own.help && <InfoTip text={own.help} />}
            {takesMusic(param) && (
              <MusicCurvePopover
                param={param}
                region={own.region}
                onPreview={setOffered}
                onAdd={own.onChange}
                onClear={own.curved ? own.onRemove : undefined}
              />
            )}
          </div>
          <div className="text-xs truncate text-muted-foreground tabular-nums" title={own.value}>
            {own.value}
          </div>
          {own.region.parentId && (
            <div
              className="text-xs truncate text-muted-foreground"
              title="An edit unlinks this copy"
            >
              Linked copy
            </div>
          )}
        </div>
      )}
      {colorTarget && (
        <ColorPopover
          key={`${colorTarget.x}`}
          target={colorTarget}
          onClose={() => setColorTarget(null)}
        />
      )}
    </div>
  );
};
