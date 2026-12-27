import type WaveSurfer from "wavesurfer.js";
import { MAX_PX_PER_SEC } from "../../utils/timeline-view";

/** Samples per drawn value: about 500 values a second, still several per pixel at MAX_PX_PER_SEC. */
const BLOCK = 16;

/** The loudest of every `block` samples. */
export function loudest(samples: Float32Array, block = BLOCK): Float32Array {
  const out = new Float32Array(Math.ceil(samples.length / block));
  for (let i = 0; i < samples.length; i++) {
    const v = Math.abs(samples[i]);
    const at = Math.floor(i / block);
    if (v > out[at]) out[at] = v;
  }
  return out;
}

/**
 * wavesurfer goes through every sample of the song on every zoom step. Its renderer gets the
 * loudest ones instead, which draw the same line; zoomed in on one region it gets all of them.
 */
export function drawCoarse(ws: WaveSurfer): void {
  ws.on("redraw", () => {
    const audio = ws.getDecodedData();
    const renderer = ws.getRenderer() as unknown as { audioData: unknown };
    if (!audio || renderer.audioData !== audio) return;
    const coarse: Float32Array[] = [];
    renderer.audioData = {
      duration: audio.duration,
      numberOfChannels: audio.numberOfChannels,
      getChannelData: (i: number) =>
        ws.options.minPxPerSec > MAX_PX_PER_SEC
          ? audio.getChannelData(i)
          : (coarse[i] ??= loudest(audio.getChannelData(i)))
    };
  });
}
