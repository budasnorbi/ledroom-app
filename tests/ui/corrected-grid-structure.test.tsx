/** @vitest-environment jsdom */
import { act, render } from "@testing-library/react";
import { expect, it, vi } from "vitest";

/** 8 s at a beat every `beatMs`. */
const songOf = (beatMs: number) => ({
  ID: "7",
  Length: 8,
  encoderDelayMs: 0,
  beatGrid: {
    beats: Array.from({ length: 8000 / beatMs }, (_, i) => ({
      offsetMs: i * beatMs,
      beatWithinBar: (i % 4) + 1
    }))
  }
});
const state = vi.hoisted(() => ({ song: null as unknown }));
vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    getSong: { useQuery: () => ({ data: state.song }) }
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);
const { useSongStructure } = await import("@render/utils/use-song-structure");
const { useWavesurferStore } = await import("@render/store/wavesurfer.store");

const RATE = 8000;
/** Silent for 4 s, then a loud 60 Hz tone for 4 s. */
const samples = Float32Array.from({ length: 8 * RATE }, (_, i) =>
  i < 4 * RATE ? 0 : Math.sin((2 * Math.PI * 60 * i) / RATE)
);
const ws = {
  getDecodedData: () => ({
    duration: 8,
    numberOfChannels: 1,
    sampleRate: RATE,
    getChannelData: () => samples
  }),
  on: () => () => undefined
};
const Probe = () => {
  useSongStructure("7");
  return null;
};
/** Time (ms) of the first loud beat, as the minimap, region kinds and show log read it. */
const loudFrom = () => {
  const { beatMs, energy } = useWavesurferStore.getState().songEnergy!;
  expect(energy).toHaveLength(beatMs.length);
  return beatMs[energy.findIndex((e) => e > 0.5)];
};

it("a grid doubled in rekordbox: the song opened again has its structure on the new beats", () => {
  state.song = songOf(500);
  useWavesurferStore.setState({ ws: ws as never });
  const first = render(<Probe />);
  expect(loudFrom()).toBe(4000);
  first.unmount();

  state.song = songOf(250); // x2 in rekordbox, the song opened again
  act(() => void render(<Probe />));
  expect(loudFrom()).toBe(4000);
});
