/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-empty-function -- fakes */
/** @vitest-environment jsdom */
import fs from "fs";
import os from "os";
import path from "path";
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
import { SqliteTimelineRepository } from "@backend/nest/features/led/timeline.sqlite";
import { TransportService } from "@backend/nest/features/led/transport.service";
import { LedStageEditor } from "@render/components/LedStageEditor";
import { SongPalette } from "@render/components/SongPalette";
import { LayoutSplitter } from "@render/components/LayoutSplitter";
import { WavesurferPlayer } from "@render/components/WavesurferPlayer";
import { useWavesurferStore } from "@render/store/wavesurfer.store";
import { replaceRegions } from "@render/utils/region-history";
import { queryClient, trpc } from "@render/utils/trpc";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast, Toaster } from "sonner";

const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));
const App = ({ children }: { children?: ReactNode }) => (
  <QueryClientProvider client={queryClient}>
    <Toaster />
    {children}
  </QueryClientProvider>
);

let showGenerated: (songId: string | null) => void = () => undefined;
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

it("a new region has the song's colors, one of its own while an arrangement is checked", async () => {
  await openSong(() => [region("a")]);
  const palette = [[255, 60, 170], [110, 0, 255]]; // prettier-ignore
  const song = [palette[0], [0, 0, 0], palette[1]];
  const drawnAt = async (x: number) => {
    const before = new Set(Object.keys(store().ledRegions));
    act(() => h.ws.emit("dblclick", x, 0));
    return Object.values(store().ledRegions).find((r) => !before.has(r.id))!.effect.col;
  };
  const settings = (more: object) =>
    act(() =>
      queryClient.setQueryData(trpc.songSettings.queryKey({ songId: "s" }), {
        ...{ songId: "s", palette },
        ...more
      } as never)
    );
  act(() =>
    queryClient.setQueryData(trpc.generatedShow.queryKey({ songId: "s" }), {
      why: { a: "arrangement only: drop" }
    } as never)
  );
  settings({});
  expect(await drawnAt(0.3)).not.toEqual(song);
  settings({ arrangementOk: true });
  expect(await drawnAt(0.6)).toEqual(song);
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

it("an arrow key on the bar under the stage resizes it, the selected region stays", async () => {
  await openSong(() => [region("a")]);
  const onDone = vi.fn();
  render(
    <LayoutSplitter size={600} total={() => 1600} onResize={() => undefined} onDone={onDone} />
  );
  act(() => store().setSelectedRegion(store().regionsPlugin!.getRegions()[0]));
  screen.getByRole("separator").focus();
  await userEvent.keyboard("{ArrowDown}");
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

const sqlite = (() => {
  try {
    return SqliteTimelineRepository.tryOpen(":memory:") !== null;
  } catch {
    return false;
  }
})();

/** Song "s" open with show `old` on a real database; `write` replaces it like tools/show-gen does. */
async function openWritten() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledroom-outside-"));
  const file = path.join(dir, "shows.db");
  const repo = SqliteTimelineRepository.tryOpen(file)!;
  const wled = new Proxy({ canStream: () => false, ownSegmentIds: () => [0] } as any, {
    get: (t, k: string) => t[k] ?? (() => undefined)
  });
  const led = new LedService(
    new TransportService(),
    repo,
    wled,
    { onFound: () => undefined } as never,
    new LayerSegments(wled)
  );
  repo.replaceRegions("s", [region("old1"), later("old2")]);
  led.loadSong("s", { bpm: 120, startOffsetMs: 0, beats: [], encoderDelayMs: 0 } as never);
  led.onOutsideWrite((id) => act(() => showGenerated(id)));
  await openSong(() => led.listRegions("s"));
  const saves = vi.fn((e: any) => void led.saveRegions(e.regions, e.deleteIds));
  h.api.ledSaveRegions = saves;
  const other = SqliteTimelineRepository.tryOpen(file)!;
  const write = (...ids: string[]) =>
    other.replaceRegions(
      "s",
      ids.map((id, i) => (i ? later(id) : region(id)))
    );
  const stored = () => repo.listRegions("s").map((r) => r.id);
  return { led, write, stored, saves };
}
const later = (id: string) => ({ ...region(id), startMs: 6000, endMs: 8000 });
const inEditor = () => Object.keys(store().ledRegions).sort();

it.skipIf(!sqlite)(
  "a show written in a terminal takes the editor over whole; undo brings the DJ's back, edit included",
  async () => {
    const { write, stored, saves } = await openWritten();
    expect(inEditor()).toEqual(["old1", "old2"]);
    write("new1", "new2");
    // the DJ moves an old region before LEDroom looked
    act(() => store().setSelectedRegion(store().regionsPlugin!.getRegions()[0]));
    render(<div data-area="timeline">the timeline</div>);
    await userEvent.click(screen.getByText("the timeline"));
    await userEvent.keyboard("{ArrowRight}");
    await wait(100);
    expect(screen.getByText("Could not save your last change")).toBeTruthy();
    expect(stored()).toEqual(["new1", "new2"]);
    expect(inEditor()).toEqual(["new1", "new2"]);
    expect(drawn().sort()).toEqual(["new1", "new2"]);
    expect(store().selectedRegion).toBeNull();
    // the show is not saved back: --remake would take it for one the DJ edited
    expect(saves.mock.calls.flatMap(([e]) => e.regions.map((r: any) => r.id))).toEqual(["old1"]);

    await userEvent.keyboard("{Control>}z{/Control}");
    await wait(600); // also the save repeated after an undo
    expect(stored()).toEqual(["old1", "old2"]);
    expect(store().ledRegions.old1.startMs).toBe(2500);
    expect(drawn().sort()).toEqual(["old1", "old2"]);
    await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
    await wait(600);
    expect(stored()).toEqual(["new1", "new2"]);
    expect(inEditor()).toEqual(["new1", "new2"]);
  }
);

it.skipIf(!sqlite)("a region held while the show is replaced is put down first", async () => {
  const { led, write, stored } = await openWritten();
  act(() => void window.dispatchEvent(new Event("pointerdown")));
  write("new1");
  act(() => void led.takeOutsideShow());
  await wait(600);
  expect(inEditor()).toEqual(["old1", "old2"]);
  act(() => void window.dispatchEvent(new Event("pointerup")));
  await wait(600);
  expect(inEditor()).toEqual(["new1"]);
  expect(stored()).toEqual(["new1"]);
});

it.skipIf(!sqlite)(
  "a show cleared outside leaves the editor empty, a second word of it changes nothing",
  async () => {
    const { led, write, stored } = await openWritten();
    write();
    act(() => void led.takeOutsideShow());
    await wait(100);
    act(() => showGenerated("s"));
    await wait(100);
    expect(inEditor()).toEqual([]);
    expect(drawn()).toEqual([]);
    expect(screen.getAllByText("This song's show was removed outside the editor")).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    await wait(100);
    expect(stored()).toEqual(["old1", "old2"]);
  }
);

it.skipIf(!sqlite)(
  "a second word of the new show, held up by a drag, keeps an undo of it",
  async () => {
    const { led, write, stored } = await openWritten();
    write("new1");
    act(() => void led.takeOutsideShow());
    await wait(100);
    act(() => void window.dispatchEvent(new Event("pointerdown")));
    act(() => showGenerated("s"));
    await wait(50);
    act(() => void window.dispatchEvent(new Event("pointerup")));
    await userEvent.keyboard("{Control>}z{/Control}");
    await wait(1000);
    expect(stored()).toEqual(["old1", "old2"]);
    expect(inEditor()).toEqual(["old1", "old2"]);
  }
);

it.skipIf(!sqlite)("a deleted region does not come back into the show made since", async () => {
  const { write, stored } = await openWritten();
  write("new1", "new2");
  act(() => store().setSelectedRegion(store().regionsPlugin!.getRegions()[0]));
  render(<div data-area="timeline">the timeline</div>);
  await userEvent.click(screen.getByText("the timeline"));
  await userEvent.keyboard("{Delete}");
  await wait(200);
  expect(inEditor()).toEqual(["new1", "new2"]);
  const old = screen.getByText("Region deleted").closest("li")!;
  await userEvent.click(within(old).getByRole("button", { name: "Undo" }));
  await wait(100);
  expect(inEditor()).toEqual(["new1", "new2"]);
  expect(stored()).toEqual(["new1", "new2"]);
});
