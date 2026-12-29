import { isColorParam, isSteppedParam, laneValue } from "@backend/nest/features/led/automation";
import type {
  AutomationParam,
  Keyframe,
  Region as LedRegion,
  Rgb
} from "@backend/nest/features/led/led.types";
import { rgbToHex } from "@render/utils/wled-fxdata";
import {
  FC,
  PointerEvent as ReactPointerEvent,
  RefObject,
  useEffect,
  useRef,
  useState
} from "react";
import { LucideRepeat } from "lucide-react";
import type { ColorTarget } from "./ColorPopover";
import { notePointRemoved } from "@render/utils/pointer-area";
import { isTypingTarget } from "@render/utils/shortcut-target";
import { curveDrag } from "@render/utils/timeline-view";
import {
  addPoint,
  isAnchor,
  moveJump,
  movePoint,
  removePoint,
  setBend,
  setValue
} from "./curve-keys";
import { CurvePattern, findPattern, SAME_TIME_MS } from "./curve-pattern";
import {
  CAPTION_HEIGHT,
  COLOR_BAND_HEIGHT,
  COLOR_BAND_TOP,
  COLOR_BAND_Y,
  formatValue,
  LaneScale,
  snapStep
} from "./lane-params";
import { LaneGrid, ValueLabel } from "./LaneGrid";

const KEY_RADIUS = 5;
/** Grab area around a point (px): larger than it looks. */
const HIT_RADIUS = 10;
/** A press that moves no further than this (px) is a click. */
const CLICK_SLOP_PX = 3;
/** Vertical drag distance (px) for a full bend change. */
const BEND_DRAG_PX = 60;
/** More points than this in view are too close to aim at: only the line and the end points show. */
const MAX_POINTS_SHOWN = 300;
/** Bend handles only on segments at least this wide (px). */
const MIN_BEND_SEGMENT_PX = 24;
/** Sample spacing (px) when drawing a curve. */
const CURVE_STEP_PX = 3;
/** Gradient stops per eased color blend: a gradient itself only blends straight. */
const BLEND_STOPS = 12;
/** Left/Right with Alt moves a point by this much (ms) instead of to the next beat. */
const FINE_NUDGE_MS = 10;
/** Size (px) of the pattern repeat handle. */
/** findPattern() per drawn lane: it scans the whole curve, and a lane only changes by an edit. */
const patterns = new WeakMap<Keyframe[], { lengthMs: number; found: CurvePattern | null }>();
const patternOf = (lane: Keyframe[], keys: Keyframe[], lengthMs: number, stepped: boolean) => {
  const hit = patterns.get(lane);
  if (hit?.lengthMs === lengthMs) return hit.found;
  const found = findPattern(keys, lengthMs, stepped);
  patterns.set(lane, { lengthMs, found });
  return found;
};

const REPEAT_HANDLE_SIZE = 18;
/** Opacity of the curves of regions other than the selected one. */
const OTHER_REGION_OPACITY = 0.45;

/** One region's part of a lane: where it is, its points and how to change them. */
export interface RegionPart {
  region: LedRegion;
  /** Its points with anchors on both edges (see curve-keys.ts); flat at the setting without a curve. */
  keys: Keyframe[];
  /** It has a curve of its own (not just the effect's setting). */
  curved: boolean;
  /** The effect's name for the parameter, and its value ("" on color lanes). */
  name: string;
  value: string;
  /** What the parameter does to the effect (an info tooltip by its name). */
  help?: string;
  x0: number;
  x1: number;
  keyX: (k: Keyframe) => number;
  /** Time in the region (ms) at lane x, snapped to the grid (quarter beats or beats) unless `free`. */
  timeAt: (x: number, free: boolean) => number;
  /** Quarter-beat grid lines. */
  subXs: number[];
  beatXs: number[];
  barXs: number[];
  /** The snap grid inside the region (ms from its start): the arrow keys' steps. */
  beatTimes: number[];
  onChange: (keys: Keyframe[]) => void;
  /** Removes the curve: the effect's own setting again. */
  onRemove: () => void;
  /** Color lanes: one color over the whole region (the effect's color, no curve). */
  setConstant: (rgb: Rgb) => void;
}

/**
 * One region's curve (or color gradient) in a lane. Other regions only show their
 * curve (a click selects them); the selected one gets the grid, its points and the
 * bend handles. A clicked point stays selected: the arrow keys move it (Up/Down: value,
 * Left/Right: to the previous/next beat; Alt: fine steps), Delete removes it.
 */
export const RegionCurve: FC<{
  param: AutomationParam;
  part: RegionPart;
  scale: LaneScale;
  width: number;
  svgRef: RefObject<SVGSVGElement | null>;
  selected: boolean;
  onSelect: () => void;
  onPickColor: (target: ColorTarget) => void;
  /** The selected point of this curve (keyboard target), if any. */
  selectedPoint: number | null;
  onSelectPoint: (i: number | null) => void;
}> = ({
  param,
  part,
  scale,
  width,
  svgRef,
  selected,
  onSelect,
  onPickColor,
  selectedPoint,
  onSelectPoint
}) => {
  const { keys, x0, x1, keyX, timeAt, onChange } = part;
  const picked = selectedPoint !== null && selectedPoint < keys.length ? selectedPoint : null;
  /** Point whose value is shown (hovered or dragged), and whether it is dragged. */
  const [active, setActive] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  /** First point of the jump (vertical line) being dragged. */
  const [draggedJump, setDraggedJump] = useState<number | null>(null);
  /** The pattern whose repeat handle is dragged, and where the handle is (ms in the region). */
  const [repeating, setRepeating] = useState<CurvePattern | null>(null);
  const [repeatAt, setRepeatAt] = useState<number | null>(null);
  const color = isColorParam(param);
  // speed and count (c3) lanes are staircases: no curve between points, so no bend handles
  const stepped = isSteppedParam(param);
  const lengthMs = part.region.endMs - part.region.startMs;

  // The wheel over a point steps its value (Alt: fine steps). A native listener: React's
  // wheel events are passive and can't keep the page from scrolling or the lanes from zooming.
  const root = useRef<SVGGElement>(null);
  const wheel = useRef<(i: number, e: WheelEvent) => void>(() => undefined);
  /**
   * Point `i`'s value one step up or down on the screen (fine: steps of 1). The period
   * lane is drawn upside down (shorter cycles higher), so up there is a smaller value.
   */
  const stepValue = (i: number, up: boolean, fine: boolean) => {
    const k = keys[i];
    if (!k || color) return;
    const step = snapStep(param, fine);
    const v = Math.max(
      scale.range.min,
      Math.min(
        scale.range.max,
        Math.round((k.v as number) / step + (up === scale.risesWithValue ? 1 : -1)) * step
      )
    );
    onChange(setValue(keys, i, v, stepped));
  };
  wheel.current = (i, e) => {
    setActive(i);
    stepValue(i, (e.deltaY || e.deltaX) < 0, e.altKey);
  };

  // Keys for the selected point, ahead of the waveform's (which would move the region).
  const keyDown = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keyDown.current = (e) => {
    if (picked === null) return;
    // Ctrl + arrow goes to the next region
    if ((e.ctrlKey || e.metaKey) && /^Arrow(Left|Right)$/.test(e.code)) return;
    const k = keys[picked];
    const later = e.code === "ArrowRight";
    if (e.code === "ArrowUp" || e.code === "ArrowDown") {
      stepValue(picked, e.code === "ArrowUp", e.altKey);
    } else if (later || e.code === "ArrowLeft") {
      const beat = later
        ? (part.beatTimes.find((t) => t > k.t + 0.5) ?? lengthMs)
        : (part.beatTimes.findLast((t) => t < k.t - 0.5) ?? 0);
      const t = e.altKey ? k.t + (later ? FINE_NUDGE_MS : -FINE_NUDGE_MS) : beat;
      // the end points can't move sideways: no edit, which would unlink a linked copy
      if (!isAnchor(keys, picked)) onChange(movePoint(keys, picked, t, k.v, lengthMs, stepped));
    } else if (e.code === "Delete" || e.code === "Backspace") {
      const next = removePoint(keys, picked, stepped);
      if (next) onChange(next);
      onSelectPoint(null);
      notePointRemoved();
    } else if (e.code === "Escape") {
      onSelectPoint(null);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };
  useEffect(() => {
    if (picked === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      keyDown.current(e);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [picked]);
  const visible = x1 >= 0 && x0 <= width;
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const point = (e.target as Element).closest("[data-point]");
      if (!point) return;
      e.preventDefault();
      e.stopPropagation();
      wheel.current(Number(point.getAttribute("data-point")), e);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [visible]);
  if (!visible) return null; // off screen
  const yOf = (k: Keyframe) => (color ? COLOR_BAND_Y : scale.toY(k.v as number));
  const localXY = (e: { clientX: number; clientY: number }) => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const pickColor = (x: number, value: Rgb, apply: (rgb: Rgb) => void, whole?: typeof apply) =>
    onPickColor({ songId: part.region.songId, x, y: COLOR_BAND_Y, value, apply, whole });
  /** A new color point at `x` (the color the band has there), or the one already there; its picker open. */
  const addColorPoint = (x: number, free: boolean) => {
    const t = timeAt(x, free);
    // the snapped time may be another point's
    const at = keys.findIndex((k) => Math.abs(k.t - t) < 0.5);
    const next = at < 0 ? addPoint(keys, t, laneValue(keys, t) as Rgb) : keys;
    const index = at < 0 ? next.findIndex((k) => k.t === t) : at;
    const value = next[index].v as Rgb;
    if (at < 0) onChange(next);
    pickColor(
      x,
      value,
      (v) => onChange(next.map((k, j) => (j === index ? { ...k, v } : k))),
      part.setConstant
    );
  };

  /**
   * Drags with pointer capture until the button is released. `onEnd` hears whether it
   * was a click: released (not cancelled by the browser) without the pointer moving.
   */
  const drag = (
    e: ReactPointerEvent,
    move: (pt: { x: number; y: number; dy: number; free: boolean }) => void,
    onEnd?: (clicked: boolean) => void
  ) => {
    e.stopPropagation();
    const target = e.currentTarget as Element;
    target.setPointerCapture(e.pointerId);
    const { clientX: startX, clientY: startY } = e;
    let still = true;
    curveDrag.set(true);
    const onMove = (ev: PointerEvent) => {
      if (still && Math.hypot(ev.clientX - startX, ev.clientY - startY) <= CLICK_SLOP_PX) return;
      still = false;
      move({ ...localXY(ev), dy: ev.clientY - startY, free: ev.altKey });
    };
    const onUp = (ev: PointerEvent) => {
      target.removeEventListener("pointermove", onMove as EventListener);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onUp, true);
      curveDrag.set(false);
      onEnd?.(still && ev.type === "pointerup");
    };
    target.addEventListener("pointermove", onMove as EventListener);
    // on the window: the dragged element may be gone by the release (scrolled out of view)
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onUp, true);
  };

  // the curve, sampled across the visible part of the region
  const left = Math.max(0, x0);
  const right = Math.min(width, x1);
  let path = "";
  if (!color && right > left) {
    // samples every few px, the visible end, and every point's own time (so the line
    // meets each point exactly; a staircase steps up or down right at it)
    const xOf = (t: number) => keyX({ t, v: 0, bend: 0 });
    const tAt = (x: number) => ((x - x0) / (x1 - x0)) * lengthMs;
    const tLeft = tAt(left);
    const tRight = tAt(right);
    const times = new Set<number>([tRight]);
    for (let x = left; x < right; x += CURVE_STEP_PX) times.add(tAt(x));
    for (const k of keys) if (k.t > tLeft && k.t < tRight) times.add(k.t);
    const stepAt = new Map(stepped ? keys.map((k, i) => [k.t, i] as const).reverse() : []);
    const point = (t: number, v: number) =>
      (path += `${path ? "L" : "M"}${xOf(t).toFixed(1)},${scale.toY(v).toFixed(1)}`);
    for (const t of [...times].sort((a, b) => a - b)) {
      const step = stepAt.get(t) ?? 0;
      if (step > 0) point(t, keys[step - 1].v as number);
      point(t, laneValue(keys, t, stepped) as number);
    }
  }
  const bandStops = color
    ? keys.flatMap((k, i) => {
        const next = keys[i + 1];
        if (!next || !k.bend) return [k];
        return Array.from({ length: BLEND_STOPS }, (_, j) => {
          const t = k.t + ((next.t - k.t) * j) / BLEND_STOPS;
          return { t, v: laneValue(keys, t)!, bend: 0 };
        });
      })
    : [];
  // a drawn pattern the rest of the region doesn't go on with: a handle where its repeats
  // end, dragged on to repeat it further (the pattern as it was when the drag began)
  // not while its handle is dragged (the drag's own pattern is kept): it scans the whole curve
  const findable = selected && part.curved && !part.region.parentId && !repeating;
  const lane = part.region.automation?.[param];
  const pattern = findable && lane ? patternOf(lane, keys, lengthMs, stepped) : null;
  const repeatMs = repeatAt ?? (repeating ?? pattern)?.endMs;
  const repeatX = repeatMs !== undefined ? keyX({ t: repeatMs, v: 0, bend: 0 }) : null;
  const gradientId = `grad-${param}-${part.region.id}`;
  // the value label: the hovered or dragged point, else the selected one
  const shownIndex = active ?? picked;
  const shown = shownIndex !== null ? keys[shownIndex] : undefined;
  const inView = (x: number) => x >= -HIT_RADIUS && x <= width + HIT_RADIUS;
  const pointsInView = keys.flatMap((k, i) => (inView(keyX(k)) ? [i] : []));
  const crowded = pointsInView.length > MAX_POINTS_SHOWN;
  /** The points drawn, also a held or selected one that is out of view (a drag needs its element). */
  const points = pointsInView.filter((i) => !crowded || isAnchor(keys, i));
  for (const i of [active, picked])
    if (i !== null && keys[i] && !points.includes(i)) points.push(i);
  points.sort((a, b) => a - b); // moved in the page, a held one would lose the pointer
  /** Vertical lines, by their first point: two points at the same time, neither on the region's edge. */
  const jumps = color
    ? []
    : keys.flatMap((k, i) => {
        if (i === draggedJump) return [i]; // also out of view: the drag needs its element
        const next = keys[i + 1];
        if (crowded || !next || isAnchor(keys, i) || isAnchor(keys, i + 1)) return [];
        return next.t - k.t <= SAME_TIME_MS && inView(keyX(k)) ? [i] : [];
      });

  return (
    <g ref={root} opacity={selected ? 1 : OTHER_REGION_OPACITY}>
      {/* the region's span: a click selects it, a double-click adds a point */}
      <rect
        x={x0}
        y={0}
        width={Math.max(0, x1 - x0)}
        height={scale.height}
        fill="transparent"
        onClick={onSelect}
        onDoubleClick={(e) => {
          onSelect();
          const { x, y } = localXY(e);
          // colors: a point with its picker open (a one-color region starts a gradient)
          if (color) {
            addColorPoint(x, e.altKey);
            return;
          }
          onChange(addPoint(keys, timeAt(x, e.altKey), scale.fromY(y, e.altKey)));
        }}
      />
      {selected && (
        <LaneGrid
          param={param}
          subXs={part.subXs}
          beatXs={part.beatXs}
          barXs={part.barXs}
          x0={left}
          x1={right}
          toY={scale.toY}
          range={scale.range}
          height={scale.height}
        />
      )}
      {color ? (
        <>
          <defs>
            <linearGradient id={gradientId} gradientUnits="userSpaceOnUse" x1={x0} x2={x1}>
              {bandStops.map((k, i) => (
                <stop
                  key={i}
                  offset={x1 > x0 ? (keyX(k) - x0) / (x1 - x0) : 0}
                  stopColor={rgbToHex(k.v as Rgb)}
                />
              ))}
            </linearGradient>
          </defs>
          <rect
            x={left}
            y={COLOR_BAND_TOP}
            width={Math.max(0, right - left)}
            height={COLOR_BAND_HEIGHT}
            rx={4}
            fill={`url(#${gradientId})`}
            pointerEvents="none"
          />
        </>
      ) : (
        <path
          d={path}
          className="stroke-primary"
          strokeWidth={2}
          fill="none"
          pointerEvents="none"
        />
      )}
      {selected && (
        <>
          {/* bend handles: the middle of each segment wide enough for one */}
          {!stepped &&
            keys.slice(0, -1).map((k, i) => {
              const next = keys[i + 1];
              if (keyX(next) - keyX(k) < MIN_BEND_SEGMENT_PX) return null;
              // one color on both ends: no blend to ease (a double-click on the band adds a point)
              if (color && rgbToHex(k.v as Rgb) === rgbToHex(next.v as Rgb)) return null;
              const mx = (keyX(k) + keyX(next)) / 2;
              if (!inView(mx)) return null;
              const my = color
                ? COLOR_BAND_Y
                : scale.toY(laneValue(keys, (k.t + next.t) / 2) as number);
              return (
                <rect
                  key={`b${i}`}
                  x={mx - 4}
                  y={my - 4}
                  width={8}
                  height={8}
                  transform={`rotate(45 ${mx} ${my})`}
                  className="cursor-ns-resize fill-background stroke-primary"
                  strokeWidth={1.5}
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    // a positive bend holds the first point's value longer: the curve sags
                    // toward wherever that point sits, so the drag follows the cursor only
                    // when the first point is the lower one on screen
                    const sign =
                      color || scale.toY(k.v as number) >= scale.toY(next.v as number) ? 1 : -1;
                    drag(e, ({ dy }) =>
                      onChange(setBend(keys, i, k.bend + (sign * dy) / BEND_DRAG_PX))
                    );
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    // on a color band the handle sits where a new point goes: add it there
                    if (color) addColorPoint(mx, e.altKey);
                    else onChange(setBend(keys, i, 0));
                  }}
                >
                  <title>
                    {color
                      ? "Drag up/down to ease the blend · double-click: new point"
                      : "Drag up/down to bend · double-click: straight"}
                  </title>
                </rect>
              );
            })}

          {/* under the points, so those stay easy to grab */}
          {jumps.map((i) => (
            <line
              key={`j${i}`}
              data-jump={i}
              x1={keyX(keys[i])}
              x2={keyX(keys[i])}
              y1={yOf(keys[i])}
              y2={yOf(keys[i + 1])}
              strokeWidth={HIT_RADIUS}
              pointerEvents="stroke"
              className="cursor-ew-resize stroke-transparent hover:stroke-primary/30"
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                onSelectPoint(null);
                setDraggedJump(i);
                drag(
                  e,
                  ({ x, free }) => onChange(moveJump(keys, i, timeAt(x, free))),
                  () => setDraggedJump(null)
                );
              }}
            >
              <title>Drag left/right: move both points</title>
            </line>
          ))}

          {points.map((i) => {
            const k = keys[i];
            const anchor = isAnchor(keys, i);
            return (
              <g
                key={`k${i}`}
                data-point={i}
                className={anchor ? "cursor-ns-resize" : "cursor-grab"}
                onPointerEnter={() => !dragging && setActive(i)}
                onPointerLeave={() => !dragging && setActive(null)}
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  onSelectPoint(i);
                  setDragging(true);
                  setActive(i);
                  drag(
                    e,
                    ({ x, y, free }) =>
                      onChange(
                        movePoint(
                          keys,
                          i,
                          timeAt(x, free),
                          color ? k.v : scale.fromY(y, free),
                          lengthMs,
                          stepped
                        )
                      ),
                    () => {
                      setDragging(false);
                      setActive(null);
                    }
                  );
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  if (!color) return;
                  // just this point: on a one-color region a new end color starts a gradient
                  // (the picker's "whole region" button still sets one color)
                  pickColor(
                    keyX(k),
                    k.v as Rgb,
                    (v) => onChange(keys.map((kk, j) => (j === i ? { ...kk, v } : kk))),
                    part.setConstant
                  );
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  const next = removePoint(keys, i, stepped);
                  onSelectPoint(null); // its number would be the next point's
                  if (next) onChange(next);
                  else if (part.curved) part.onRemove();
                }}
              >
                <title>
                  {(color ? rgbToHex(k.v as Rgb) : formatValue(param, k.v as number)) +
                    (anchor
                      ? " · drag up/down · right-click: remove the curve"
                      : " · right-click: delete") +
                    (color ? "" : " · wheel: change the value") +
                    " · click, then arrow keys: move"}
                </title>
                {/* invisible, larger grab area */}
                <circle cx={keyX(k)} cy={yOf(k)} r={HIT_RADIUS} fill="transparent" />
                {i === picked && (
                  <circle
                    cx={keyX(k)}
                    cy={yOf(k)}
                    r={KEY_RADIUS + 3}
                    fill="none"
                    className="stroke-primary"
                    strokeWidth={1.5}
                  />
                )}
                <circle
                  cx={keyX(k)}
                  cy={yOf(k)}
                  r={KEY_RADIUS}
                  className="stroke-background"
                  strokeWidth={2}
                  fill={color ? rgbToHex(k.v as Rgb) : "var(--primary)"}
                />
              </g>
            );
          })}

          {crowded && (
            <text
              x={left + 6}
              y={13}
              pointerEvents="none"
              className="fill-muted-foreground text-[11px]"
            >
              zoom in for its points
            </text>
          )}

          {repeatX !== null && repeatX >= left && repeatX <= right && (
            <g>
              <line
                x1={repeatX}
                x2={repeatX}
                y1={0}
                y2={scale.height}
                className="stroke-primary"
                strokeWidth={1.5}
                strokeDasharray="4 3"
                pointerEvents="none"
              />
              <foreignObject
                x={repeatX - REPEAT_HANDLE_SIZE / 2}
                y={CAPTION_HEIGHT + 4}
                width={REPEAT_HANDLE_SIZE}
                height={REPEAT_HANDLE_SIZE}
              >
                <div
                  className="flex items-center justify-center rounded-full shadow cursor-ew-resize size-full bg-primary text-primary-foreground"
                  title="Drag right: the pattern repeats behind it · drag left: fewer repeats · click: repeat to the region's end"
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    const base = (repeating ?? pattern)!;
                    let moved = false;
                    let last = base.endMs;
                    onSelectPoint(null);
                    setRepeating(base);
                    drag(
                      e,
                      ({ x, free }) => {
                        // back down to two repeats, or on to the region's end
                        const t = Math.max(2 * base.periodMs, timeAt(x, free));
                        if (t === last) return;
                        moved = true;
                        last = t;
                        setRepeatAt(t);
                        onChange(base.until(t));
                      },
                      (clicked) => {
                        if (clicked && !moved) onChange(base.filled);
                        setRepeating(null);
                        setRepeatAt(null);
                      }
                    );
                  }}
                >
                  <LucideRepeat className="size-3" />
                </div>
              </foreignObject>
            </g>
          )}

          {shown && !color && (
            <ValueLabel
              x={keyX(shown)}
              y={yOf(shown)}
              width={width}
              height={scale.height}
              text={formatValue(param, shown.v as number)}
            />
          )}
        </>
      )}
    </g>
  );
};
