/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const save = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    useUtils: () => ({
      getSong: { getData: () => ({ Title: "Song" }) },
      wledListDevices: { fetch: async () => [{ id: "d1" }] },
      wledGetCatalog: {
        fetch: async () => ({ effects: ["Solid", "Fest Laser"], fxdata: ["", ""] })
      },
      client: {
        generatedShow: { query: async () => null },
        saveShowExample: { mutate: save }
      }
    })
  })
);

const { useShowLog } = await import("@render/utils/show-log");
const { useWavesurferStore } = await import("@render/store/wavesurfer.store");
const { DEFAULT_WLED_EFFECT } = await import("@render/utils/wled-fxdata");

const beats = 16;
const flat = (v: unknown) => Array.from({ length: beats }, () => v);
const open = {
  ws: { destroy: () => {} },
  songEnergy: {
    beatMs: Array.from({ length: beats }, (_, i) => i * 500),
    structure: { kind: flat("drop"), gap: flat(false), energy: flat(1), bass: flat(1) }
  }
} as never;
type Open = { songEnergy: object };
const region = {
  id: "r",
  songId: "s",
  label: "r",
  startMs: 0,
  endMs: 4000,
  effect: { ...DEFAULT_WLED_EFFECT, fx: 1 }
};

describe("show log: closing a song", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    save.mockClear();
    useWavesurferStore.setState(open);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("logs an edit made just before, though the player empties the store first", async () => {
    const { unmount } = renderHook(() => useShowLog("s"));
    useWavesurferStore.setState({ ledRegions: { r: region } });
    useWavesurferStore.getState().destroy();
    unmount();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ songId: "s", regions: [expect.objectContaining({ beats: 8 })] })
    );
  });

  it("logs no empty show for a song closed before its regions were read", async () => {
    const { unmount } = renderHook(() => useShowLog("s"));
    useWavesurferStore.setState({ songEnergy: { ...(open as never as Open).songEnergy } as never });
    useWavesurferStore.getState().destroy();
    unmount();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(save).not.toHaveBeenCalled();
  });

  it("logs nothing when nothing changed since the last time", async () => {
    renderHook(() => useShowLog("s"));
    useWavesurferStore.setState({ ledRegions: { r: region } });
    await vi.advanceTimersByTimeAsync(6000);
    expect(save).toHaveBeenCalledTimes(1);
    useWavesurferStore.getState().destroy();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(save).toHaveBeenCalledTimes(1);
  });
});
