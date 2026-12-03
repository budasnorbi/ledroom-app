/** @vitest-environment jsdom */
import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const SONG = {
  ID: "7",
  Length: 4,
  encoderDelayMs: 0,
  beatGrid: {
    beats: Array.from({ length: 8 }, (_, i) => ({ offsetMs: i * 500, beatWithinBar: (i % 4) + 1 }))
  }
};
vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    getSong: { useQuery: () => ({ data: SONG }) },
    songStems: { useQuery: () => ({ data: null, isFetched: true }) }
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);
const analysed = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@render/utils/song-structure", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  beatFeatures: () => ({ loud: [], bass: [] }),
  detectStructure: () => {
    analysed.calls++;
    return { kind: ["calm"], energy: [0.5], loud: [], bass: [], gap: [false], boundaries: [0] };
  }
}));

const { useSongStructure } = await import("@render/utils/use-song-structure");
const { useWavesurferStore } = await import("@render/store/wavesurfer.store");

/** A waveform whose audio is decoded once `decode()` is called, telling its "ready" listeners. */
function fakeWaveform() {
  const listeners: (() => void)[] = [];
  let audio: unknown = null;
  return {
    ws: {
      getDecodedData: () => audio,
      on: (_: string, fn: () => void) => {
        listeners.push(fn);
        return () => listeners.splice(listeners.indexOf(fn), 1);
      }
    },
    decode() {
      audio = {
        duration: 4,
        numberOfChannels: 1,
        sampleRate: 8000,
        getChannelData: () => new Float32Array(1)
      };
      listeners.forEach((fn) => fn());
    }
  };
}

const Probe = ({ name }: { name: string }) => {
  const structure = useSongStructure("7");
  return <span data-testid={name}>{structure ? "known" : "analysing"}</span>;
};

describe("useSongStructure", () => {
  it("every component using it gets the structure, analysed once, when the audio is ready", () => {
    const waveform = fakeWaveform();
    useWavesurferStore.setState({ ws: waveform.ws as never });
    // the generate button and the section marks panel, both mounted before the audio is decoded
    render(
      <>
        <Probe name="generate" />
        <Probe name="marks" />
      </>
    );
    expect(screen.getByTestId("generate")).toHaveTextContent("analysing");

    act(() => waveform.decode());

    expect(screen.getByTestId("generate")).toHaveTextContent("known");
    expect(screen.getByTestId("marks")).toHaveTextContent("known");
    expect(analysed.calls).toBe(1);
  });
});
