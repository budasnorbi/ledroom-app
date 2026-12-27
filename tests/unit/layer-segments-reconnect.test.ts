import { LayerSegments } from "@backend/nest/features/led/layer-segments";
import { DJ_LAYER_SEGMENT_NAME } from "@backend/nest/features/led/led.constants";
import type { WledDevice } from "@backend/nest/features/led/led.types";
import type { SeenSegment, WledClient } from "@backend/nest/features/led/wled.client";
import { beforeEach, expect, it, vi } from "vitest";

const device = { id: "d", host: "10.0.0.1" } as WledDevice;
const own = [{ id: 0, start: 0, stop: 60, name: "" }];
let report: (segments: SeenSegment[], back?: boolean) => void;
let layers: LayerSegments;
const setLayerSegments = vi.fn(() => true);

beforeEach(() => {
  setLayerSegments.mockClear();
  layers = new LayerSegments({
    onOwnSegmentsChanged: () => () => undefined,
    onSegments: (l: (host: string, s: SeenSegment[], back?: boolean) => void) => {
      report = (segments, back) => l(device.host, segments, back);
    },
    getCatalog: async () => ({ ver: "16.0.1", segments: own, maxSegments: 32 }),
    setLayerSegments
  } as unknown as WledClient);
});

const setUp = async () => {
  layers.ensure(device, DJ_LAYER_SEGMENT_NAME);
  await layers.idle(device.host);
};

it("deck 2's segments sent into a dead connection are made again once the strip is back", async () => {
  await setUp();
  // the strip had restarted: the set-up only made its old connection close, it was never taken
  report(own, true);
  await setUp();
  expect(setLayerSegments).toHaveBeenCalledTimes(2);
});

it("a state sent just before the strip made them doesn't count", async () => {
  await setUp();
  report(own);
  await setUp();
  expect(setLayerSegments).toHaveBeenCalledTimes(1);
});
