import { useDjStore } from "@render/store/dj.store";
import { useWavesurferStore } from "@render/store/wavesurfer.store";
import { LocalFest } from "@render/utils/stage-frames";
import { afterEach, expect, it } from "vitest";

afterEach(() => useDjStore.getState().setEnabled(false));

it("shows the strip's live picture in DJ mode, not the editor's paused moment", () => {
  const col = [
    [255, 0, 0],
    [0, 0, 0],
    [0, 0, 0]
  ];
  const region = { id: "r", startMs: 0, endMs: 9999, effect: { fx: 0, pal: 0, col } };
  const segments = [{ id: 0, start: 0, stop: 10, name: "" }];
  const catalog = { ledCount: 10, effects: ["Solid"], segments, paletteDefs: {}, palettes: [] };
  useWavesurferStore.setState({
    bpm: 120,
    livePreview: true,
    ledRegions: { r: region as never },
    previewClock: { regionId: "r", atMs: 100 }
  });
  const live = { deviceId: "d", width: 10, height: 1, rgb: new Uint8Array(30) };
  const drawn = () =>
    new LocalFest().compose("d", catalog as never, live as never, undefined, () => ({
      flip: false
    }));
  expect(drawn()!.rgb[0]).toBe(255);
  useDjStore.getState().setEnabled(true);
  expect(drawn()).toBeNull();
});
