/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-empty-function -- a fake WaveSurfer */
/** @vitest-environment jsdom */
import type { Region as LedRegion } from "@backend/nest/features/led/led.types";
import { WavesurferPlayer } from "@render/components/WavesurferPlayer";
import { useWavesurferStore } from "@render/store/wavesurfer.store";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {} })) as any;
  globalThis.ResizeObserver ??= class {
    observe() {}
    disconnect() {}
  } as any;
  return {
    ws: null as any,
    duration: 60,
    regions: [] as any[],
    viewWidth: 1000
  };
});

vi.mock("@render/utils/use-song-main-color", () => ({ useSongColors: () => null }));
vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    getSong: { useQuery: () => ({ data: h.song }) },
    useUtils: () => ({
      client: new Proxy(
        {},
        {
          get: (_, proc: string) => ({
            query: async () => (proc === "ledListRegions" ? h.regions : []),
            mutate: async () => undefined
          })
        }
      )
    })
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);
vi.mock("@render/utils/show-device", async () =>
  (await import("./fake-wavesurfer")).showDeviceModule()
);
vi.mock("@render/components/waveform/minimap", async () =>
  (await import("./fake-wavesurfer")).minimapModule()
);
vi.mock("@render/utils/timeline-patched", async () =>
  (await import("./fake-wavesurfer")).timelineModule()
);
vi.mock("wavesurfer.js/dist/plugins/minimap.js", async () =>
  (await import("./fake-wavesurfer")).minimapPluginModule()
);
vi.mock("wavesurfer.js/dist/webaudio.js", async () =>
  (await import("./fake-wavesurfer")).webAudioModule()
);
vi.mock("wavesurfer.js", async () =>
  (await import("./fake-wavesurfer")).waveSurferModule(
    (ws) => (h.ws = ws),
    () => h.duration
  )
);

const region = (id: string, startMs: number, endMs: number, more = {}): LedRegion =>
  ({
    id,
    songId: "s",
    label: id,
    startMs,
    endMs,
    effect: {
      fx: 1,
      sx: 128,
      ix: 128,
      pal: 0,
      col: [
        [255, 0, 0],
        [0, 0, 0],
        [0, 0, 0]
      ]
    },
    ...more
  }) as LedRegion;

const open = async (regions: LedRegion[]) => {
  h.regions = regions;
  h.song = {
    url: "x",
    encoderDelayMs: 0,
    beatGrid: { bpm: 120, startOffsetMs: 1000, beats: [] }
  };
  render(<WavesurferPlayer songId="s" />);
  await act(async () => {
    h.ws.emit("ready", h.duration);
    await new Promise((r) => setTimeout(r, 5));
  });
};
const shown = (id: string) =>
  useWavesurferStore
    .getState()
    .regionsPlugin!.getRegions()
    .find((r) => r.id === id)!;
const select = (id: string) =>
  act(() => useWavesurferStore.getState().setSelectedRegion(shown(id)));

/** Fit mode: every region's on-screen width follows the window's, so a resize moves its edges. */
const rect = (left: number, right: number) =>
  ({ left, top: 0, right, bottom: 40, width: right - left, height: 40, x: left, y: 0 }) as DOMRect;
const paintGeometry = () => {
  const w = h.viewWidth;
  h.ws.getWrapper().getBoundingClientRect = () => rect(0, w);
  shown("a").element!.getBoundingClientRect = () => rect(0, w * 0.2);
  shown("b").element!.getBoundingClientRect = () => rect(w * 0.4, w * 0.6);
};
const frameWidth = () => h.ws.getWrapper().querySelector('[data-group-frame="1"]').style.width;

beforeEach(() => {
  (window as any).electron = {};
});
afterEach(cleanup);

it("the group frame keeps its width in step with the window when resized fully zoomed out", async () => {
  await open([
    region("a", 0, 10000, { groupId: "g" }),
    region("b", 20000, 30000, { groupId: "g" })
  ]);
  h.viewWidth = 1000;
  paintGeometry();
  select("a");
  expect(frameWidth()).toBe("606px"); // 0.6 * 1000 + the 3 px pad on both sides

  h.viewWidth = 800; // the window is dragged narrower while the timeline still fits
  paintGeometry();
  act(() => h.ws.emit("resize"));
  await act(async () => new Promise((r) => requestAnimationFrame(() => r(undefined))));
  expect(frameWidth()).toBe("486px");
});

it("the group frame ends with the song: past it, it would make the timeline longer", async () => {
  await open([
    region("a", 0, 10000, { groupId: "g" }),
    region("b", 50000, 60000, { groupId: "g" })
  ]);
  h.viewWidth = 1000;
  paintGeometry();
  shown("b").element!.getBoundingClientRect = () => rect(800, 1000);
  select("a");
  expect(frameWidth()).toBe("1003px"); // from 3 px before the first region to the song's end
});
