import { drawCoarse, loudest } from "@render/components/waveform/coarse-wave";
import { MAX_PX_PER_SEC } from "@render/utils/timeline-view";
import { expect, it } from "vitest";

it("keeps every peak, of both signs", () => {
  expect([...loudest(new Float32Array([0, 0.5, -0.75, 0, 0, -0.25, 1]), 3)]).toEqual([
    0.75, 0.25, 1
  ]);
});

it("the waveform is drawn from few values, zoomed in on a region from all of them", () => {
  const full = new Float32Array(1600);
  const audio = { duration: 0.2, numberOfChannels: 1, getChannelData: () => full };
  const renderer = { audioData: audio as typeof audio };
  let redraw = () => undefined as void;
  const ws = {
    options: { minPxPerSec: 40 },
    on: (_: string, f: () => void) => (redraw = f),
    getDecodedData: () => audio,
    getRenderer: () => renderer
  };
  drawCoarse(ws as never);
  redraw();
  expect(renderer.audioData.getChannelData()).toHaveLength(100);
  expect(audio.getChannelData()).toBe(full); // the song's analysis reads this one
  ws.options.minPxPerSec = MAX_PX_PER_SEC + 1;
  expect(renderer.audioData.getChannelData()).toBe(full);
});
