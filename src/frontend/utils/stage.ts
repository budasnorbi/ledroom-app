import { DEFAULT_LED_COUNT, isAppSegment } from "@backend/nest/features/led/led.constants";
import type { StageObject, WledCatalog, WledDevice } from "@backend/nest/features/led/led.types";

/**
 * Stage plan geometry, shared by the Stage block (Konva) and the Region strips
 * view (canvas). Every WLED device is one LED strip on the stage. Coordinates are
 * "world" px: a strip is drawn along its local x axis, centered on (x, y),
 * rotated by `rotation` degrees.
 */

/** World px per LED along a strip. */
export const LED_PITCH = 4;
/** Strip thickness in world px. */
export const STRIP_THICKNESS = 14;
/** Editor snap grid in world px. */
export const GRID_SIZE = 20;
/** Stage plan size in world px. */
export const WORLD_WIDTH = 2400;
export const WORLD_HEIGHT = 1200;
/** Vertical gap between stacked strips (new or not yet placed devices). */
export const STRIP_GAP = 3 * GRID_SIZE;

/** LED count of a device's strip (a default length until its catalog is known). */
export function stripLedCount(catalog: WledCatalog | undefined): number {
  return catalog?.ledCount ?? DEFAULT_LED_COUNT;
}

export type PlacedDevice = WledDevice & { x: number; y: number };

/** Devices with a stage position; unplaced ones are stacked below the placed ones. */
export function placeDevices(devices: WledDevice[]): PlacedDevice[] {
  let nextY = devices.reduce((max, d) => (d.y === null ? max : Math.max(max, d.y)), 0);
  return devices.map((d) => {
    if (d.x !== null && d.y !== null) return d as PlacedDevice;
    nextY = nextStripY(nextY);
    return { ...d, x: WORLD_WIDTH / 2, y: nextY };
  });
}

/** y for a strip added below the lowest one at `lowestY` (0 = none yet). */
export function nextStripY(lowestY: number): number {
  const y = lowestY ? lowestY + STRIP_GAP : WORLD_HEIGHT / 4;
  return Math.min(WORLD_HEIGHT - GRID_SIZE, Math.round(y / GRID_SIZE) * GRID_SIZE);
}

/**
 * A stage object's lines in its own frame (centered on 0,0, before rotation):
 * each line starts where the one before ends, turned by its `turn` (degrees,
 * clockwise: screen y points down). `ux`, `uy` is a line's direction, one LED
 * pitch long; `width` × `height` the size of the whole shape.
 */
export function objectLines(lines: readonly StageObject["lines"][number][]): {
  lines: { line: StageObject["lines"][number]; x: number; y: number; ux: number; uy: number }[];
  width: number;
  height: number;
} {
  let angle = 0;
  let x = 0;
  let y = 0;
  const placed = lines.map((line) => {
    angle += (line.turn * Math.PI) / 180;
    // whole steps stay exact (cos 90° is not quite 0)
    // (+ 0 turns -0 into 0)
    const ux = (Math.round(Math.cos(angle) * 1e9) / 1e9) * LED_PITCH + 0;
    const uy = (Math.round(Math.sin(angle) * 1e9) / 1e9) * LED_PITCH + 0;
    const start = { line, x, y, ux, uy };
    x += ux * line.count;
    y += uy * line.count;
    return start;
  });
  const xs = [0, ...placed.map((l) => l.x + l.ux * l.line.count)];
  const ys = [0, ...placed.map((l) => l.y + l.uy * l.line.count)];
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  return {
    lines: placed.map((l) => ({ ...l, x: l.x - cx, y: l.y - cy })),
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys)
  };
}

/**
 * A strip's own WLED segments (not the app's layer segments) as lines, in LED
 * order: one line per segment, each turning right from the one before; LEDs
 * no segment covers become a line of their own, straight on.
 */
export function segmentLines(
  deviceId: string,
  segments: WledCatalog["segments"]
): StageObject["lines"] {
  const own = segments
    .filter((s) => !isAppSegment(s.name) && s.stop > s.start)
    .sort((a, b) => a.start - b.start);
  const lines: StageObject["lines"] = [];
  let at = own[0]?.start ?? 0;
  for (const s of own) {
    if (s.start > at) lines.push({ deviceId, start: at, count: s.start - at, turn: 0 });
    // overlapping segments: only the LEDs not drawn yet
    const from = Math.max(s.start, at);
    if (s.stop > from) lines.push({ deviceId, start: from, count: s.stop - from, turn: 90 });
    at = Math.max(at, s.stop);
  }
  return lines.map((l, i) => (i ? l : { ...l, turn: 0 }));
}

/**
 * Chains the lines' first LEDs: a line goes on where the line before it on the
 * same strip ended; a strip's first line keeps its own start. Gaps are skipped.
 */
export function chainLines(lines: readonly StageObject["lines"][number][]): StageObject["lines"] {
  const next = new Map<string, number>();
  return lines.map((line) => {
    if (!line.deviceId) return line;
    const start = next.get(line.deviceId) ?? line.start;
    next.set(line.deviceId, start + line.count);
    return { ...line, start };
  });
}

/** Axis-aligned bounds of all strips (rotation included), or null when there are none. */
export function stripsBounds(
  /** `height`: a stage object's (objectLines), whose lines stick out by half their thickness */
  strips: { x: number; y: number; rotation: number; length: number; height?: number }[]
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  if (strips.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of strips) {
    const a = (s.rotation * Math.PI) / 180;
    const hx = s.length / 2 + (s.height === undefined ? 0 : STRIP_THICKNESS / 2);
    const hy = (s.height ?? 0) / 2 + STRIP_THICKNESS / 2;
    for (const [lx, ly] of [
      [-hx, -hy],
      [hx, -hy],
      [hx, hy],
      [-hx, hy]
    ]) {
      const x = s.x + lx * Math.cos(a) - ly * Math.sin(a);
      const y = s.y + lx * Math.sin(a) + ly * Math.cos(a);
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  return { minX, minY, maxX, maxY };
}

/**
 * The spot nearest to `x`, `y` where a strip or object lies on the plan as a whole;
 * one longer than the plan is centered on it.
 */
export function clampToPlan(
  shape: { rotation: number; length: number; height?: number },
  x: number,
  y: number
): { x: number; y: number } {
  const { maxX, maxY } = stripsBounds([{ ...shape, x: 0, y: 0 }])!;
  const fit = (v: number, half: number, size: number) =>
    half * 2 > size ? size / 2 : Math.max(half, Math.min(size - half, v));
  return { x: fit(x, maxX, WORLD_WIDTH), y: fit(y, maxY, WORLD_HEIGHT) };
}

/** A strip or object turned to `rotation`, moved back where its ends would leave the plan. */
export function turned<T extends { x: number; y: number }>(
  shape: T,
  rotation: number,
  size: { length: number; height?: number }
): T & { rotation: number } {
  return { ...shape, rotation, ...clampToPlan({ ...size, rotation }, shape.x, shape.y) };
}

/** Where LED `i` of a strip or line `count` LEDs long hangs along it: from the far end when wired backwards. */
export const ledSlot = (line: { flip?: boolean }, count: number, i: number): number =>
  line.flip ? count - 1 - i : i;

/**
 * The strips' ids by their angle around the stage's middle, each at the middle of its LEDs;
 * strips side by side or stacked, with nothing to go around: along the row or column.
 */
export function aroundStage(
  strips: Parameters<typeof ledPositions>[0],
  objects: Parameters<typeof ledPositions>[1]
): string[] {
  const mean = (of: readonly { x: number; y: number }[]) => ({
    x: of.reduce((sum, p) => sum + p.x, 0) / of.length,
    y: of.reduce((sum, p) => sum + p.y, 0) / of.length
  });
  const leds = Map.groupBy(ledPositions(strips, objects), (led) => led.deviceId);
  const places = strips.map((s) => ({ id: s.id, ...mean(leds.get(s.id) ?? [s]) }));
  const range = (of: number[]) => Math.max(...of) - Math.min(...of);
  if (range(places.map((p) => p.y)) <= GRID_SIZE)
    return places.sort((a, b) => a.x - b.x).map((p) => p.id);
  if (range(places.map((p) => p.x)) <= GRID_SIZE)
    return places.sort((a, b) => a.y - b.y).map((p) => p.id);
  const middle = mean(places);
  const angle = (p: { x: number; y: number }) => Math.atan2(p.y - middle.y, p.x - middle.x);
  return places.sort((a, b) => angle(a) - angle(b)).map((p) => p.id);
}

/** A strip this near to upright on the plan (degrees) stands in the 3D view. */
const UPRIGHT_WITHIN = 10;

/**
 * Where the LEDs are in the 3D view: on the floor as on the plan, but a strip of its own that is
 * upright on the plan stands on its lower end (`height`), at its middle's place. Objects stay flat.
 */
export function ledPositions3D(
  strips: Parameters<typeof ledPositions>[0],
  objects: Parameters<typeof ledPositions>[1]
): (LedPosition & { height: number })[] {
  const inObjects = new Set(objects.flatMap((o) => o.lines.map((l) => l.deviceId)));
  const foot = new Map(
    strips
      .filter((s) => !inObjects.has(s.id))
      .filter((s) => Math.abs((((s.rotation % 180) + 180) % 180) - 90) <= UPRIGHT_WITHIN)
      .map((s) => [s.id, { y: s.y, half: (s.ledCount * LED_PITCH) / 2 }])
  );
  return ledPositions(strips, objects).map((led) => {
    const at = foot.get(led.deviceId);
    return at ? { ...led, y: at.y, height: at.y + at.half - led.y } : { ...led, height: 0 };
  });
}

/** How far the tube's cover is from the LEDs, in LEDs: about 20 mm at 144 LEDs/m. */
const COVER_DISTANCE = 3;
/** Share of an LED's light on the cover, by how many LEDs further along it falls. */
const COVER_LIGHT = Array.from(
  { length: 4 * COVER_DISTANCE + 1 },
  (_, away) => 1 / (1 + (away / COVER_DISTANCE) ** 2) ** 2
);

/** Which stretch without a gap each LED is in: light only mixes within one. */
export function tubeRuns(leds: readonly (LedPosition & { height: number })[]): number[] {
  let run = 0;
  return leds.map((led, n) => {
    const before = leds[n - 1];
    if (
      before &&
      (before.deviceId !== led.deviceId ||
        Math.hypot(led.x - before.x, led.y - before.y, led.height - before.height) >
          1.5 * LED_PITCH)
    )
      run++;
    return run;
  });
}

/** The light on a tube's cover over each LED, its neighbours' mixed in; `light` is linear r, g, b per LED. */
export function mixInTube(light: Float32Array, runs: readonly number[], out: Float32Array): void {
  for (let n = 0; n < runs.length; n++) {
    let r = 0;
    let g = 0;
    let b = 0;
    let total = 0;
    for (let away = 1 - COVER_LIGHT.length; away < COVER_LIGHT.length; away++) {
      const from = n + away;
      if (runs[from] !== runs[n]) continue;
      const share = COVER_LIGHT[Math.abs(away)];
      r += light[from * 3] * share;
      g += light[from * 3 + 1] * share;
      b += light[from * 3 + 2] * share;
      total += share;
    }
    out[n * 3] = r / total;
    out[n * 3 + 1] = g / total;
    out[n * 3 + 2] = b / total;
  }
}

/** One LED's center on the stage plan (world px). */
export type LedPosition = { deviceId: string; led: number; x: number; y: number };

/**
 * Where every LED is on the plan, as the Stage block draws it: strips in an
 * object follow the object's lines, the other strips lie straight.
 */
export function ledPositions(
  strips: readonly {
    id: string;
    x: number;
    y: number;
    rotation: number;
    ledCount: number;
    flip?: boolean;
  }[],
  objects: readonly Pick<StageObject, "x" | "y" | "rotation" | "lines">[]
): LedPosition[] {
  const out: LedPosition[] = [];
  const place = (
    deviceId: string,
    led: number,
    lx: number,
    ly: number,
    at: { x: number; y: number; rotation: number }
  ) => {
    const a = (at.rotation * Math.PI) / 180;
    out.push({
      deviceId,
      led,
      x: at.x + lx * Math.cos(a) - ly * Math.sin(a),
      y: at.y + lx * Math.sin(a) + ly * Math.cos(a)
    });
  };
  const inObjects = new Set(objects.flatMap((o) => o.lines.map((l) => l.deviceId)));
  for (const s of strips) {
    if (inObjects.has(s.id)) continue;
    for (let i = 0; i < s.ledCount; i++)
      place(s.id, i, (ledSlot(s, s.ledCount, i) + 0.5 - s.ledCount / 2) * LED_PITCH, 0, s);
  }
  for (const o of objects) {
    for (const { line, x, y, ux, uy } of objectLines(o.lines).lines) {
      if (!line.deviceId) continue;
      for (let j = 0; j < line.count; j++) {
        const at = ledSlot(line, line.count, j) + 0.5;
        place(line.deviceId, line.start + j, x + ux * at, y + uy * at, o);
      }
    }
  }
  return out;
}
