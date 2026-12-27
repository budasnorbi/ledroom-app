import { LayerSegments } from "@backend/nest/features/led/layer-segments";
import { regionLayerSegmentName } from "@backend/nest/features/led/led.constants";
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

const use = async (layer: number) => {
  layers.ensure(device, regionLayerSegmentName(layer));
  await layers.idle(device.host);
};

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
