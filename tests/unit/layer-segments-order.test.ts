import { LayerSegments } from "@backend/nest/features/led/layer-segments";
import {
  DJ_LAYER_SEGMENT_NAME,
  regionLayerSegmentName
} from "@backend/nest/features/led/led.constants";
import type { WledDevice } from "@backend/nest/features/led/led.types";
import type { WledClient } from "@backend/nest/features/led/wled.client";
import { beforeEach, expect, it } from "vitest";

const device = { id: "d", host: "10.0.0.1" } as WledDevice;
const own = { id: 0, start: 0, stop: 60, name: "" };
type Segment = typeof own;
let onStrip: Segment[];
let layers: LayerSegments;

beforeEach(() => {
  onStrip = [own];
  layers = new LayerSegments({
    onOwnSegmentsChanged: () => () => undefined,
    onSegments: () => undefined,
    getCatalog: async () => ({ ver: "16.0.1", segments: onStrip, maxSegments: 32 }),
    setLayerSegments: (_: WledDevice, made: Segment[]) => {
      const kept = onStrip.filter((s) => !made.some((m) => m.id === s.id));
      onStrip = [...kept, ...made].sort((a, b) => a.id - b.id);
      return true;
    }
  } as unknown as WledClient);
});

const set = async (name: string) => {
  layers.ensure(device, name);
  await layers.idle(device.host);
};
const use = (layer: number) => set(regionLayerSegmentName(layer));

it("a darkening layer stays over the layer under it, whichever the song needs first", async () => {
  await use(2);
  await use(1);
  await use(2);
  const names = ["", regionLayerSegmentName(1), regionLayerSegmentName(2)];
  expect(onStrip.map((s) => s.name)).toEqual(names);
  const [, under, over] = onStrip.map((s) => s.id);
  expect(layers.get(device.host, regionLayerSegmentName(1), 0)).toBe(under);
  expect(layers.get(device.host, regionLayerSegmentName(2), 0)).toBe(over);
});

it("nothing moves when the layers were made in order", async () => {
  await use(1);
  await use(2);
  await use(1);
  expect(layers.get(device.host, regionLayerSegmentName(1), 0)).toBe(1);
  expect(layers.get(device.host, regionLayerSegmentName(2), 0)).toBe(2);
  expect(onStrip).toHaveLength(3);
});

it("deck 2 stays over deck 1's layers, made before them: a darkening one is not for it", async () => {
  const names = [regionLayerSegmentName(1), regionLayerSegmentName(2), DJ_LAYER_SEGMENT_NAME];
  await set(DJ_LAYER_SEGMENT_NAME);
  await use(2);
  await use(1);
  for (let i = 0; i < 2; i++) for (const name of [...names].reverse()) await set(name);
  expect(onStrip.map((s) => s.name)).toEqual(["", ...names]);
  expect(names.map((n) => layers.get(device.host, n, 0))).toEqual(
    onStrip.slice(1).map((s) => s.id)
  );
});
