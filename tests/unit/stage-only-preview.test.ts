import { useWavesurferStore } from "@render/store/wavesurfer.store";
import { LocalFest } from "@render/utils/stage-frames";
import { expect, it } from "vitest";

const solid = (id: string, layer: number, rgb: number[], hidden?: boolean) => ({
  id,
  layer,
  hidden,
  startMs: 0,
  endMs: 9999,
  effect: { fx: 0, pal: 0, col: [rgb, [0, 0, 0], [0, 0, 0]] }
});
const catalog = {
  ledCount: 10,
  effects: ["Solid"],
  segments: [{ id: 0, start: 0, stop: 10, name: "" }],
  paletteDefs: {},
  palettes: []
};
const drawn = () => new LocalFest().compose("d", catalog as never, null);

const show = (base: object | null) =>
  useWavesurferStore.setState({
    bpm: 120,
    livePreview: true,
    ledRegions: {
      ...(base && { base }),
      top: solid("top", 1, [0, 0, 255])
    } as never,
    previewClock: { regionId: "base", atMs: 100 }
  });

it("Stage only, paused: hiding the region the frame is anchored on leaves the other layers drawn", () => {
  show(solid("base", 0, [255, 0, 0]));
  expect([...drawn()!.rgb.slice(0, 3)]).toEqual([255, 0, 255]);
  show(solid("base", 0, [255, 0, 0], true));
  expect([...(drawn()?.rgb.slice(0, 3) ?? [])]).toEqual([0, 0, 255]);
});

it("Stage only, paused: deleting the region the frame is anchored on leaves the other layers drawn", () => {
  show(null);
  expect([...(drawn()?.rgb.slice(0, 3) ?? [])]).toEqual([0, 0, 255]);
});
