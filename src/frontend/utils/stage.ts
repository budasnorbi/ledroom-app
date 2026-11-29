import type { WledCatalog, WledDevice } from "@backend/nest/features/led/led.types";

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
  return catalog?.ledCount ?? 60;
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

/** Axis-aligned bounds of all strips (rotation included), or null when there are none. */
export function stripsBounds(
  strips: { x: number; y: number; rotation: number; length: number }[]
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  if (strips.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of strips) {
    const a = (s.rotation * Math.PI) / 180;
    const hx = s.length / 2;
    const hy = STRIP_THICKNESS / 2;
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
