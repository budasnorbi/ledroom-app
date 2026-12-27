import type { StageObject } from "./led.types";

/**
 * The scene canvas: the stage's strips laid end to end in order, as one long
 * virtual strip an effect can run over. Every stage object is a canvas of its own
 * (its lines in order, gaps included); the strips in no object share one, in the
 * stage's strip order. Each WLED segment shows its window of the canvas:
 * calculated over all of it, drawn only where the segment is, so several
 * controllers show pieces of one picture. A region for a strip group has a canvas
 * of the group's strips alone. Shared by the backend (what the strips
 * are sent) and the renderer (the stage view).
 */

/** How a region spreads over the scene; none = every strip plays the whole effect. */
export type Spread = "flow" | "step";

/**
 * Where a segment is on the canvas, in canvas pixels: its first LED starts at
 * `from`, its last one ends at `to` (below `from`: wired backwards).
 */
export interface StripWindow {
  from: number;
  to: number;
  total: number;
}

/** A segment's place in the scene. */
export interface StripPlace {
  /** The canvas has a pixel per LED: the effect runs through the strips. */
  flow?: StripWindow;
  /** The canvas has a pixel per strip: the effect jumps from strip to strip. */
  step?: StripWindow;
  /** Wired backwards: an effect of its own starts from the segment's other end. */
  flip: boolean;
}

export interface SceneLayout {
  objects: readonly Pick<StageObject, "lines">[];
  /** The stage's strips in order. */
  strips: readonly { id: string; ledCount: number; flip?: boolean; groups?: string[] }[];
}

type Line = Pick<StageObject["lines"][number], "deviceId" | "start" | "count" | "flip" | "groups">;

/** The lines in strip group `group`, with the gaps between two of them. */
function groupLines(lines: readonly Line[], group: string): Line[] {
  const strip = (i: number, step: number) => {
    while (lines[i] && !lines[i].deviceId) i += step;
    return lines[i];
  };
  return lines.filter((_, i) =>
    [strip(i, -1), strip(i, 1)].every((l) => l?.groups?.includes(group))
  );
}

/** Longest canvas a window can address (u16 on the wire). */
const MAX_CANVAS = 0xffff;

/**
 * The place of LEDs `start`..`stop` of a strip in the scene, or, with a strip
 * `group`, on the group's own canvas: null when they are not in it. A group with
 * no strips on this stage counts as none: a show made for another stage plays.
 * shortcut: a segment over several lines is placed from its first line to its last
 * one, evenly, and one partly in lines is squeezed where its window would run below
 * pixel 0 (played backwards: past the canvas's end); give each line its own WLED segment
 * where gaps or flips lie between.
 */
export function stripPlace(
  scene: SceneLayout,
  deviceId: string,
  { start, stop }: { start: number; stop: number },
  group?: string
): StripPlace | null {
  const inObjects = new Set(scene.objects.flatMap((o) => o.lines.map((l) => l.deviceId)));
  const loose: Line[] = scene.strips
    .filter((s) => !inObjects.has(s.id))
    .map((s) => ({ deviceId: s.id, start: 0, count: s.ledCount, flip: s.flip, groups: s.groups }));
  const canvases: Line[][] = [...scene.objects.map((o) => o.lines), loose];
  const grouped = group ? canvases.flatMap((lines) => groupLines(lines, group)) : [];
  for (const lines of grouped.length ? [grouped] : canvases) {
    const slots = lines.filter((l) => l.deviceId).length;
    let total = 0;
    let slot = 0;
    let found: {
      from: number;
      to: number;
      /** The LEDs that are in lines: `first` up to `end`. */
      first: number;
      end: number;
      slot: number;
      lastSlot: number;
      flip: boolean;
    } | null = null;
    for (const line of lines) {
      const end = line.start + line.count;
      if (line.deviceId === deviceId && line.start < stop && start < end) {
        const at = total;
        const position = (led: number) =>
          at + (line.flip ? line.count - (led - line.start) : led - line.start);
        found ??= {
          from: position(Math.max(start, line.start)),
          to: 0,
          first: Math.max(start, line.start),
          end: 0,
          slot,
          lastSlot: slot,
          flip: !!line.flip
        };
        found.lastSlot = slot;
        found.first = Math.min(found.first, Math.max(start, line.start));
        found.end = Math.max(found.end, Math.min(stop, end));
        found.to = position(Math.min(stop, end));
      }
      if (line.deviceId) slot++;
      total += line.count;
    }
    if (!found) continue;
    // the window is spread over the whole segment: LEDs of it in no line lie past the lines'
    // ends, so that those in one keep their size and place
    const perLed = (found.to - found.from) / (found.end - found.first);
    const past = (from: number, leds: number) =>
      Math.max(0, Math.min(MAX_CANVAS, Math.round(from + (leds && leds * perLed))));
    return {
      flow:
        total <= MAX_CANVAS
          ? {
              from: past(found.from, start - found.first),
              to: past(found.to, stop - found.end),
              total
            }
          : undefined,
      // a single strip has nowhere to step to: it plays the effect itself
      step: slots > 1 ? { from: found.slot, to: found.lastSlot + 1, total: slots } : undefined,
      flip: found.flip
    };
  }
  return grouped.length ? null : { flip: false };
}

/** The window on the canvas played backwards. */
export const mirrorWindow = ({ from, to, total }: StripWindow): StripWindow => ({
  from: Math.max(0, total - from),
  to: Math.max(0, total - to),
  total
});

/** The canvas pixel LED `led` of a segment `count` LEDs long shows (as the firmware's Draw16). */
export function canvasPixel(window: StripWindow, count: number, led: number): number {
  const at = Math.floor(window.from + ((led + 0.5) * (window.to - window.from)) / count);
  return Math.max(0, Math.min(window.total - 1, at));
}
