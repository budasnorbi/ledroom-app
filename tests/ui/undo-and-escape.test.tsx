/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-empty-function -- fakes */
/** @vitest-environment jsdom */
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  window.matchMedia ??= (() => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {}
  })) as any;
  globalThis.ResizeObserver = class {
    constructor(private readonly on: (e: unknown[]) => void) {}
    observe() {
      this.on([{ contentRect: { width: 800, height: 400 } }]);
    }
    unobserve() {}
    disconnect() {}
  } as any;
  return { ws: null as any, api: {} as Record<string, (input: any) => unknown> };
});

vi.mock("electron", () => ({ app: { getPath: () => "", isPackaged: false } }));
vi.mock("@render/utils/theme", async (actual) => ({
  ...(await actual<object>()),
  useThemeColors: () => new Proxy({}, { get: () => "#000" })
}));
vi.mock("@render/components/Stage3D", () => ({ Stage3D: () => null }));
// Konva without a canvas: a group is a button whose click selects it
vi.mock("react-konva", () => {
  const box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  const none = () => null;
  return {
    ...{ Stage: box, Layer: box, Line: none, Rect: none, Shape: none, Text: none },
    Group: ({ onClick }: { onClick?: () => void }) => (
      <button data-testid="shape" onClick={() => onClick?.()} />
    )
  };
});
vi.mock("@render/utils/use-song-main-color", () => ({ useSongMainColor: () => null }));
vi.mock("@render/components/waveform/minimap", () => ({
  setupMinimap: () => ({ applyTheme: () => undefined, dispose: () => undefined })
}));
vi.mock("@render/utils/timeline-patched", () => ({
  default: { create: () => ({ setOptions: () => undefined }) }
}));
vi.mock("wavesurfer.js/dist/plugins/minimap.js", () => ({ default: { create: () => ({}) } }));
vi.mock("wavesurfer.js/dist/webaudio.js", () => ({
  default: class {
    paused = true;
    currentTime = 0;
    destroy() {}
  }
}));
vi.mock("wavesurfer.js", () => ({
  default: {
    create: ({ container }: { container: HTMLElement }) => {
      const on: Record<string, Set<(...a: any[]) => void>> = {};
      const view = container.appendChild(document.createElement("div"));
      const wrapper = view.appendChild(document.createElement("div"));
      const ws: any = {
        options: {},
        on: (e: string, f: any) => ((on[e] ??= new Set()).add(f), () => on[e].delete(f)),
        once: (e: string, f: any) => ws.on(e, f),
        emit: (e: string, ...a: any[]) => on[e]?.forEach((f) => f(...a)),
        registerPlugin: (p: any) => p._init?.(ws),
        getWrapper: () => wrapper,
        getDuration: () => 60,
        getDecodedData: () => null,
        getCurrentTime: () => 0,
        getWidth: () => 1000,
        getScroll: () => 0,
        setScroll: () => undefined,
        setOptions: () => undefined,
        zoom: () => undefined,
        isPlaying: () => false,
        pause: () => undefined,
        setMuted: () => undefined,
        setTime: () => undefined,
        destroy: () => view.remove()
      };
      return (h.ws = ws);
    }
  }
}));

import { stripPlace } from "@backend/nest/features/led/canvas";
import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { LayerSegments } from "@backend/nest/features/led/layer-segments";
import { LedService } from "@backend/nest/features/led/led.service";
import { InMemoryTimelineRepository } from "@backend/nest/features/led/timeline.repository";
import { TransportService } from "@backend/nest/features/led/transport.service";
import { LedStageEditor } from "@render/components/LedStageEditor";
import { SongPalette } from "@render/components/SongPalette";
import { LayoutSplitter } from "@render/components/LayoutSplitter";
import { WavesurferPlayer } from "@render/components/WavesurferPlayer";
import { useWavesurferStore } from "@render/store/wavesurfer.store";
import { replaceRegions } from "@render/utils/region-history";
import { queryClient } from "@render/utils/trpc";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast, Toaster } from "sonner";

const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));
const App = ({ children }: { children?: ReactNode }) => (
  <QueryClientProvider client={queryClient}>
    <Toaster />
    {children}
  </QueryClientProvider>
);

let showGenerated: (songId: string) => void = () => undefined;
beforeEach(() => {
  queryClient.clear();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  Element.prototype.setPointerCapture ??= () => undefined;
  Element.prototype.releasePointerCapture ??= () => undefined;
  (window as any).electron = {
    onWledLive: () => () => undefined,
    onShowGenerated: (cb: typeof showGenerated) => {
      showGenerated = cb;
      return () => undefined;
    },
    sendTrpcEvent: async ({ procedureName, data }: { procedureName: string; data?: string }) => {
      await new Promise((r) => setTimeout(r, 2));
      const out = await h.api[procedureName]?.(data ? JSON.parse(data) : undefined);
      return structuredClone(out ?? null);
    }
  };
});
afterEach(() => {
  toast.dismiss();
  cleanup();
});

// --- stage ---

function stage() {
  const wled = new Proxy(
    { canStream: () => true, savedLedCount: () => 100, ownSegmentIds: () => [0] },
    { get: (t: any, k: string) => t[k] ?? (() => undefined) }
  );
  const led = new LedService(
    new TransportService(),
    new InMemoryTimelineRepository(),
    wled as never,
    { onFound: () => undefined } as never,
    new LayerSegments(wled as never)
  );
  const add = (name: string) =>
    led.upsertDevice({
      ...{ name, host: name, mac: name, latencyMs: 0, idle: "off", x: 100, y: 100, rotation: 0 }
    } as never);
  h.api = {
    stageList: () => led.listStages(),
    stageObjects: () => led.getStageObjects(),
    stageSaveObjects: ({ objects }) => led.saveStageObjects(objects),
    wledListDevices: () => led.listDevices(),
    wledUpsertDevice: (d) => led.upsertDevice(d),
    wledDeleteDevice: ({ id }) => led.deleteDevice(id),
    wledOrderDevices: ({ ids }) => led.orderDevices(ids),
    wledMeasuredDelays: () => ({}),
    wledGetCatalog: () => ({ ver: "1", ledCount: 100, effects: [], fxdata: [], segments: [] }),
    stripGroups: () => led.getStripGroups()
  };
  return { led, add };
}
const names = (led: LedService) => led.listDevices().map((d) => d.name);

/** Removes the first strip in the editor; Undo is still to be clicked. */
async function removeFirstStrip() {
  const { led, add } = stage();
  ["A", "B", "C"].forEach(add);
  const ui = render(
    <App>
      <LedStageEditor />
    </App>
  );
  await vi.waitFor(() => expect(screen.getAllByTestId("shape")).toHaveLength(3));
  await userEvent.click(screen.getByRole("button", { name: "Edit stage" }));
  await userEvent.click(screen.getAllByTestId("shape")[0]);
  await userEvent.click(screen.getByRole("button", { name: "Remove" }));
  await vi.waitFor(() => expect(names(led)).toEqual(["B", "C"]));
  return { led, ui };
}

it("control: Undo of a removed strip puts it back in its place in the strip order", async () => {
  const { led } = await removeFirstStrip();
  await userEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await wait(100);
  expect(names(led)).toEqual(["A", "B", "C"]);
});

it("Undo of a removed strip from another tab puts it back in its place too", async () => {
  const { led, ui } = await removeFirstStrip();
  ui.rerender(<App />); // the Set Builder tab: the stage is gone, the message is not
  await userEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await wait(100);
  expect(names(led)).toEqual(["A", "B", "C"]);
});

it("Undo of a removed object keeps the order effects flow through a group of two objects", async () => {
  const { led, add } = stage();
  const a = add("A");
  const b = add("B");
  const object = (id: string, deviceId: string) => ({
    ...{ id, name: id, x: 100, y: 100, rotation: 0 },
    lines: [{ deviceId, start: 0, count: 100, turn: 0, groups: ["g"] }]
  });
  led.saveStripGroups(
    [{ id: "g", name: "walls" }],
    [object("left", a.id), object("right", b.id)] as never,
    {}
  );
  const flowFrom = (deviceId: string) =>
    stripPlace(
      {
        objects: led.getStageObjects(),
        strips: led.listDevices().map((d) => ({ id: d.id, ledCount: 100 }))
      },
      deviceId,
      { start: 0, stop: 100 },
      "g"
    )?.flow?.from;
  expect(flowFrom(a.id)).toBe(0);
  render(
    <App>
      <LedStageEditor />
    </App>
  );
  await vi.waitFor(() => expect(screen.getAllByTestId("shape")).toHaveLength(2));
  await userEvent.click(screen.getAllByTestId("shape")[0]);
  await userEvent.click(screen.getByRole("button", { name: "Remove object" }));
  await vi.waitFor(() => expect(led.getStageObjects()).toHaveLength(1));
  await userEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await vi.waitFor(() => expect(led.getStageObjects()).toHaveLength(2));
  expect(flowFrom(a.id)).toBe(0);
});

// --- timeline ---

const region = (id: string) => ({
  ...{ id, songId: "s", label: id, startMs: 2000, endMs: 4000 },
  effect: DEFAULT_WLED_EFFECT
});
const store = () => useWavesurferStore.getState();

/** Opens song "s" with the saved regions `saved()`; the strip's effect list loads when `catalog` does. */
async function openSong(saved: () => unknown[], catalog: Promise<unknown> = new Promise(() => {})) {
  const beats = Array.from({ length: 100 }, (_, i) => ({
    ...{ offsetMs: 1000 + i * 500, bpm: 120, beatWithinBar: (i % 4) + 1 }
  }));
  h.api = {
    getSong: () => ({
      ...{ url: "x", encoderDelayMs: 0, beatGrid: { bpm: 120, startOffsetMs: 1000, beats } }
    }),
    ledListRegions: saved,
    songSettings: ({ songId }) => ({ songId }),
    wledListDevices: () => [{ id: "d", name: "d" }],
    wledGetCatalog: () => catalog
  };
  render(
    <App>
      <SongPalette songId="s" />
      <WavesurferPlayer songId="s" />
    </App>
  );
  await vi.waitFor(() => expect(store().ws).toBeTruthy());
  act(() => h.ws.emit("ready", 60));
  await wait(50);
}
const drawn = () =>
  store()
    .regionsPlugin!.getRegions()
    .map((r) => r.id);

it("Escape closes the song's colors and leaves the selected region selected", async () => {
  await openSong(() => [region("a")]);
  act(() => store().setSelectedRegion(store().regionsPlugin!.getRegions()[0]));
  await userEvent.click(screen.getByRole("button", { name: "Song colors" }));
  expect(screen.getByText("Automatic colors")).toBeTruthy();
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByText("Automatic colors")).toBeNull();
  expect(store().selectedRegion?.id).toBe("a");
});

it("a background show saved just before the effect list loads is drawn on the waveform", async () => {
  let saved: unknown[] = [];
  let loaded: (catalog: unknown) => void = () => undefined;
  await openSong(() => saved, new Promise((r) => (loaded = r)));
  expect(drawn()).toEqual([]);
  saved = [region("show")]; // written by the generator's process, which then ends
  loaded({ effects: [], fxdata: [], segments: [], ledCount: 100, ver: "1" });
  await wait(50);
  act(() => showGenerated("s"));
  await wait(50);
  expect(Object.keys(store().ledRegions)).toEqual(["show"]);
  expect(drawn()).toEqual(["show"]);
});

it("an arrow key on the bar beside the stage resizes it, the selected region stays", async () => {
  await openSong(() => [region("a")]);
  const onDone = vi.fn();
  render(
    <LayoutSplitter
      layout="columns"
      size={600}
      total={() => 1600}
      onResize={() => undefined}
      onDone={onDone}
    />
  );
  act(() => store().setSelectedRegion(store().regionsPlugin!.getRegions()[0]));
  screen.getByRole("separator").focus();
  await userEvent.keyboard("{ArrowLeft}");
  expect(onDone).toHaveBeenCalled();
  expect(store().ledRegions.a.startMs).toBe(2000);
});

it("arrow keys move the selected region, but not after a click on the stage", async () => {
  await openSong(() => [region("a")]);
  render(
    <>
      <div data-area="stage">the stage</div>
      <div data-area="timeline">the timeline</div>
    </>
  );
  act(() => store().setSelectedRegion(store().regionsPlugin!.getRegions()[0]));
  await userEvent.click(screen.getByText("the stage"));
  await userEvent.keyboard("{ArrowRight}");
  expect(store().ledRegions.a.startMs).toBe(2000);
  await userEvent.click(screen.getByText("the timeline"));
  await userEvent.keyboard("{ArrowRight}");
  expect(store().ledRegions.a.startMs).toBe(2500);
});

it("saves an original before its copy: the backend plays no copy without its original", async () => {
  await openSong(() => []);
  const saved: string[] = [];
  h.api.ledSaveRegions = (e) => void saved.push(...e.regions.map((r: any) => r.id));
  const copy = { ...region("copy"), startMs: 0, endMs: 1000, parentId: "a" };
  act(() => replaceRegions({ copy, a: region("a") } as never));
  await wait(50);
  expect(saved).toEqual(["a", "copy"]);
});
