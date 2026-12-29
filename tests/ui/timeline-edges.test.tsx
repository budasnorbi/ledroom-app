/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-empty-function -- a fake WaveSurfer */
/** @vitest-environment jsdom */
import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import { RegionInputSchema } from "@backend/nest/features/led/led.schemas";
import type { Region as LedRegion } from "@backend/nest/features/led/led.types";
import { WavesurferPlayer } from "@render/components/WavesurferPlayer";
import { useWavesurferStore } from "@render/store/wavesurfer.store";
import { notePointRemoved } from "@render/utils/pointer-area";
import { clashes } from "@render/utils/region-clash";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {} })) as any;
  globalThis.ResizeObserver ??= class {
    observe() {}
    disconnect() {}
  } as any;
  return {
    ws: null as any,
    saved: [] as any[],
    duration: 60,
    regions: [] as any[],
    upserts: [] as any[],
    edits: 0,
    frames: 0,
    song: null as any,
    onCreate: undefined as ((ws: any) => void) | undefined
  };
});

vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    getSong: { useQuery: () => ({ data: h.song }) },
    useUtils: () => ({
      client: new Proxy(
        {},
        {
          get: (_, proc: string) => ({
            query: async () => (proc === "ledListRegions" ? h.regions : []),
            mutate: async (input: unknown) => {
              if (proc === "ledPreviewAt") h.frames++;
              if (proc === "ledSaveRegions")
                h.edits += h.upserts.push(...(input as any).regions) ? 1 : 0;
            }
          })
        }
      )
    })
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);
vi.mock("@render/utils/show-device", () => ({
  showCatalog: () => null,
  fetchShowCatalog: () => new Promise(() => undefined)
}));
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
// the player around the real regions plugin: setTime tells seeking, then timeupdate, as wavesurfer does
vi.mock("wavesurfer.js", () => ({
  default: {
    create: ({ container }: { container: HTMLElement }) => {
      const on: Record<string, Set<(...a: any[]) => void>> = {};
      const view = container.appendChild(document.createElement("div"));
      const wrapper = view.appendChild(document.createElement("div"));
      let time = 0;
      const ws: any = {
        options: {},
        on: (e: string, f: any) => ((on[e] ??= new Set()).add(f), () => on[e].delete(f)),
        once: (e: string, f: any) => ws.on(e, f),
        emit: (e: string, ...a: any[]) => on[e]?.forEach((f) => f(...a)),
        registerPlugin: (p: any) => p._init?.(ws),
        getWrapper: () => wrapper,
        getDuration: () => h.duration,
        getDecodedData: () => null,
        getCurrentTime: () => time,
        getWidth: () => 1000,
        getScroll: () => 0,
        setScroll: () => undefined,
        setOptions: () => undefined,
        zoom: () => undefined,
        isPlaying: () => false,
        pause: () => undefined,
        setMuted: () => undefined,
        playPause: vi.fn(),
        setTime: (t: number) => {
          time = Math.max(0, Math.min(t, h.duration));
          ws.emit("seeking", time);
          ws.emit("timeupdate", time);
        },
        destroy: () => view.remove()
      };
      h.onCreate?.(ws);
      return (h.ws = ws);
    }
  }
}));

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

/** 120 BPM; the first beat (a downbeat) at 1 s, the last at 59.5 s. */
const open = async (regions: LedRegion[], songId = "s", duration = 60) => {
  h.regions = regions;
  h.duration = duration;
  const beats = [];
  for (let ms = 1000, i = 0; ms < duration * 1000; ms += 500, i++)
    beats.push({ offsetMs: ms, bpm: 120, beatWithinBar: (i % 4) + 1 });
  h.song = { url: "x", encoderDelayMs: 0, beatGrid: { bpm: 120, startOffsetMs: 1000, beats } };
  const ui = render(<WavesurferPlayer songId={songId} />);
  await act(async () => {
    h.ws.emit("ready", duration);
    await new Promise((r) => setTimeout(r, 5));
  });
  return ui;
};
const store = () => useWavesurferStore.getState();
const shown = (id: string) =>
  store()
    .regionsPlugin!.getRegions()
    .find((r) => r.id === id)!;
const select = (id: string) => act(() => store().setSelectedRegion(shown(id)));

beforeEach(() => {
  h.upserts = [];
  h.onCreate = undefined;
  (window as any).electron = {};
});
afterEach(cleanup);

it("control: the right arrow moves a region a beat later", async () => {
  await open([region("a", 2000, 4000)]);
  select("a");
  fireEvent.keyDown(window, { code: "ArrowRight" });
  expect(store().ledRegions.a.startMs).toBe(2500);
});

it("the left arrow never moves a region that starts before the first beat to the right", async () => {
  await open([region("a", 0, 4000)]);
  select("a");
  fireEvent.keyDown(window, { code: "ArrowLeft" });
  expect(store().ledRegions.a.startMs).toBeLessThanOrEqual(0);
});

it("Shift + right arrow in the song's last bar never moves a region to the left", async () => {
  await open([region("a", 59500, 59900)]); // the last bar line is at 59 s
  select("a");
  fireEvent.keyDown(window, { code: "ArrowRight", shiftKey: true });
  expect(store().ledRegions.a.startMs).toBeGreaterThanOrEqual(59500);
});

it("Space held down plays or pauses once", async () => {
  await open([]);
  fireEvent.keyDown(window, { code: "Space" });
  for (let i = 0; i < 3; i++) fireEvent.keyDown(window, { code: "Space", repeat: true });
  expect(h.ws.playPause).toHaveBeenCalledTimes(1);
});

it("Alt + click selects the clicked region, not the one that ends where it starts", async () => {
  // bad / 1000 * 1000 is a hair below bad, as for 1 % of all times
  const bad = Array.from({ length: 50000 }, (_, i) => i + 2000).find((x) => (x / 1000) * 1000 < x)!;
  await open([region("before", 1000, bad), region("clicked", bad, bad + 2000)]);
  fireEvent.click(shown("clicked").element!, { altKey: true });
  expect(store().selectedRegion?.id).toBe("clicked");
});

it("regions pasted into a shorter song stay inside it", async () => {
  const ui = await open([region("a", 1000, 3000), region("b", 50000, 52000)]);
  act(() => store().setSelection(shown("a"), ["a", "b"]));
  fireEvent.keyDown(window, { key: "c", ctrlKey: true });
  ui.unmount();
  await open([], "short", 30);
  fireEvent.keyDown(window, { key: "v", ctrlKey: true });
  // the second one starts past the song's end: left out
  await act(async () => undefined);
  expect(h.upserts).toHaveLength(1);
  expect(h.upserts[0].endMs).toBeLessThanOrEqual(30000);
});

it("a region pasted across a shorter song's end is cut there", async () => {
  const ui = await open([region("a", 1000, 3000), region("b", 25000, 52000)]);
  act(() => store().setSelection(shown("a"), ["a", "b"]));
  fireEvent.keyDown(window, { key: "c", ctrlKey: true });
  ui.unmount();
  await open([], "short", 30);
  fireEvent.keyDown(window, { key: "v", ctrlKey: true });
  await act(async () => undefined);
  expect(h.upserts).toHaveLength(2);
  expect(Math.max(...h.upserts.map((r) => r.endMs))).toBe(30000);
});

it("the frame around a region group follows an undo of its move", async () => {
  // layout: 1000 px for the song, regions placed by their left / right in percent
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement
  ) {
    const pct = this.style.left.endsWith("%") && this.style.right.endsWith("%");
    const left = pct ? parseFloat(this.style.left) * 10 : 0;
    const right = pct ? 1000 - parseFloat(this.style.right) * 10 : 1000;
    return { left, right, top: 0, bottom: 200, width: right - left, height: 200 } as DOMRect;
  });
  await open([
    region("a", 6000, 12000, { groupId: "g" }),
    region("b", 12000, 18000, { groupId: "g" })
  ]);
  act(() => store().setSelection(shown("a"), ["a", "b"]));
  const frame = h.ws.getWrapper().querySelector("[data-group-frame]") as HTMLElement;
  const before = frame.style.left;
  fireEvent.keyDown(window, { code: "ArrowRight" });
  expect(frame.style.left).not.toBe(before);
  fireEvent.keyDown(window, { key: "z", ctrlKey: true });
  expect(shown("a").start).toBe(6);
  expect(frame.style.left).toBe(before);
});

const press = (more = {}) => fireEvent.keyDown(window, { code: "KeyS", key: "s", ...more });
const spans = () =>
  Object.values(store().ledRegions)
    .sort((a, b) => a.startMs - b.startMs)
    .map((r) => [r.startMs, r.endMs]);

it("S splits the selected region on the beat at the playhead; one undo joins it again", async () => {
  await open([region("a", 2000, 6000)]);
  select("a");
  act(() => h.ws.setTime(3.6));
  h.upserts = [];
  h.edits = 0;
  press();
  await act(async () => undefined);
  expect(h.edits).toBe(1);
  expect(spans()).toEqual([
    [2000, 3500],
    [3500, 6000]
  ]);
  expect(shown("a").end).toBe(3.5);
  const second = Object.keys(store().ledRegions).find((id) => id !== "a")!;
  expect(shown(second).start).toBe(3.5);
  expect(store().selectedIds).toEqual([second]);
  // the second half first: saved after the shortened first one, the strip playing it went dark between
  await act(async () => undefined);
  expect(h.upserts.map((r) => r.id)).toEqual([second, "a"]);
  fireEvent.keyDown(window, { key: "z", ctrlKey: true });
  expect(spans()).toEqual([[2000, 6000]]);
  expect(shown("a").end).toBe(6);
  expect(shown(second)).toBeUndefined();
});

it("redoing a split saves the second half first, like the split", async () => {
  await open([region("a", 2000, 6000)]);
  select("a");
  act(() => h.ws.setTime(4));
  press();
  const second = Object.keys(store().ledRegions).find((id) => id !== "a")!;
  fireEvent.keyDown(window, { key: "z", ctrlKey: true });
  h.upserts.length = 0;
  fireEvent.keyDown(window, { key: "y", ctrlKey: true });
  await act(async () => undefined);
  expect(h.upserts.map((r) => r.id)).toEqual([second, "a"]);
});

it("Shift + S splits exactly at the playhead, every selected region there", async () => {
  await open([
    region("a", 2000, 6000),
    region("b", 3000, 5000, { layer: 1 }),
    region("c", 7000, 9000)
  ]);
  act(() => store().setSelection(shown("a"), ["a", "b", "c"]));
  act(() => h.ws.setTime(3.6));
  press({ shiftKey: true });
  expect(spans()).toEqual([
    [2000, 3600],
    [3000, 3600],
    [3600, 6000],
    [3600, 5000],
    [7000, 9000]
  ]);
});

it("S leaves a region alone when the playhead is not inside it, and with Ctrl", async () => {
  await open([region("a", 2000, 6000)]);
  select("a");
  for (const s of [2.1, 6, 8]) {
    act(() => h.ws.setTime(s));
    select("a");
    press();
  }
  act(() => h.ws.setTime(4));
  press({ ctrlKey: true });
  expect(spans()).toEqual([[2000, 6000]]);
});

it("copies of a split original keep their whole look, a split copy is unlinked", async () => {
  await open([
    region("a", 2000, 6000),
    region("b", 10000, 14000, { parentId: "a" }),
    region("c", 20000, 24000, { parentId: "a" })
  ]);
  select("a");
  act(() => h.ws.setTime(4));
  h.upserts = [];
  press();
  expect(store().ledRegions.b.parentId).toBeUndefined();
  expect(store().ledRegions.c.parentId).toBe("b");
  // the new original is saved before the copy that links to it
  await act(async () => undefined);
  const ids = h.upserts.map((r) => r.id);
  expect(ids.indexOf("b")).toBeLessThan(ids.indexOf("c"));
  act(() => h.ws.setTime(22));
  select("c");
  press();
  expect(Object.values(store().ledRegions).every((r) => !r.parentId)).toBe(true);
  expect(spans()).toHaveLength(5);
});

it("a region copied before its split is pasted whole", async () => {
  const bri = [
    { t: 0, v: 0, bend: 0 },
    { t: 4000, v: 200, bend: 0 }
  ];
  await open([region("a", 2000, 6000, { automation: { bri } })]);
  select("a");
  fireEvent.keyDown(window, { key: "c", ctrlKey: true });
  act(() => h.ws.setTime(4));
  press();
  act(() => h.ws.setTime(10));
  fireEvent.keyDown(window, { key: "v", ctrlKey: true });
  const pasted = Object.values(store().ledRegions).find((r) => r.startMs === 10000)!;
  expect(pasted.automation!.bri).toEqual(bri);
});

/** 1000 px for the song: presses `el` at `fromX` and moves through `xs`; `release` lets it go. */
const grab = async (el: HTMLElement, fromX: number, xs: number[]) => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    ...{ left: 0, right: 1000, top: 0, bottom: 200, width: 1000, height: 200 }
  } as DOMRect);
  await act(() => new Promise((r) => setTimeout(r, 5))); // the plugin draws the region first
  const at = (clientX: number) => ({ clientX, clientY: 10, pointerId: 1, button: 0 });
  fireEvent.pointerDown(el, { ...at(fromX), bubbles: true, composed: true });
  for (const x of xs) fireEvent.pointerMove(document, at(x));
  return { release: () => fireEvent.pointerUp(document, at(xs.at(-1)!)) };
};
const layered = () => [
  region("under", 2000, 6000),
  region("mid", 2000, 6000, { layer: 1 }),
  region("top", 2000, 6000, { layer: 2 })
];

it("a drag refused because every layer is taken saves the region where it was", async () => {
  await open([...layered(), region("a", 12000, 14000)]);
  const { release } = await grab(shown("a").element!, 215, [205, 65]);
  expect(store().ledRegions.a.startMs).toBe(3000);
  // an edit made just before the drag is saved now, with the place it is dragged to
  h.upserts = [store().ledRegions.a];
  release();
  expect(store().ledRegions.a.startMs).toBe(12000);
  await act(async () => undefined);
  expect(h.upserts.at(-1)).toMatchObject({ id: "a", startMs: 12000, endMs: 14000 });
});

it("a region dragged out and back is saved where it was", async () => {
  await open([region("a", 12000, 14000)]);
  const { release } = await grab(shown("a").element!, 215, [205, 65, 215]);
  h.upserts = [];
  release();
  await act(async () => undefined);
  expect(h.upserts.at(-1)).toMatchObject({ id: "a", startMs: 12000, endMs: 14000 });
});

it("S pressed while a region is stretched over the next one does not split it onto that one", async () => {
  await open([region("a", 2000, 6000), region("b", 7000, 10000)]);
  select("a");
  act(() => h.ws.setTime(4));
  const edge = shown("a").element!.querySelector<HTMLElement>('[part*="handle-right"]')!;
  const { release } = await grab(edge, 100, [105, 150]);
  press();
  release();
  expect(Object.values(store().ledRegions).filter((r) => clashes(store().ledRegions, r))).toEqual(
    []
  );
});

it("Ctrl+Z pressed during a drag leaves no overlap for a redo to bring back", async () => {
  await open([region("a", 2000, 4000), region("b", 7000, 10000)]);
  const { release } = await grab(shown("a").element!, 50, [55, 135]);
  fireEvent.keyDown(window, { key: "z", ctrlKey: true });
  release();
  fireEvent.keyDown(window, { key: "z", ctrlKey: true });
  fireEvent.keyDown(window, { key: "y", ctrlKey: true });
  expect(shown("a").start).toBe(7);
  expect(clashes(store().ledRegions, store().ledRegions.a)).toBe(false);
});

it("an arrow key refused for one of the selected regions leaves every one on its lane", async () => {
  await open([
    ...layered(),
    region("a", 1000, 2000),
    region("b", 7000, 8000),
    region("wall", 8000, 9000)
  ]);
  act(() => store().setSelection(shown("a"), ["a", "b"]));
  fireEvent.keyDown(window, { code: "ArrowRight" });
  expect(store().ledRegions.a).toMatchObject({ startMs: 1000, endMs: 2000 });
  expect(store().ledRegions.b).toMatchObject({ startMs: 7000, endMs: 8000 });
  expect(store().ledRegions.b.layer).toBeUndefined();
  await act(async () => undefined);
  expect(h.upserts.at(-1)).toMatchObject({ id: "a", startMs: 1000 });
});

it("an edit whose save failed stays whole when a strip's effect list comes in", async () => {
  let catalogLoaded = () => {};
  (window as any).electron = { onWledCatalog: (cb: () => void) => (catalogLoaded = cb) };
  await open([region("a", 2000, 4000)]);
  select("a");
  fireEvent.keyDown(window, { code: "ArrowRight" }); // the database (h.regions) never gets it
  await act(() => new Promise((r) => setTimeout(r, 450)));
  h.regions = [region("a", 2000, 4000, { effect: { ...region("a", 0, 1).effect, fx: 7 } })];
  await act(async () => {
    catalogLoaded();
    await new Promise((r) => setTimeout(r, 5));
  });
  expect(shown("a").start).toBe(2.5);
  expect(store().ledRegions.a).toMatchObject({ startMs: 2500, effect: { fx: 7 } });
});

it("a region held when another window takes over is let go there: the keys work again", async () => {
  await open([region("a", 12000, 14000)]);
  await grab(shown("a").element!, 215, [205, 65]);
  fireEvent.blur(window); // Alt+Tab: the release goes to the other window
  expect(store().ledRegions.a.startMs).toBe(3000);
  fireEvent.pointerMove(document, { clientX: 500, clientY: 10, pointerId: 1 });
  expect(store().ledRegions.a.startMs).toBe(3000);
  fireEvent.keyDown(window, { code: "ArrowRight" });
  expect(store().ledRegions.a.startMs).toBe(3500);
});

it("a group moved to the song's start is saved in one go, as the backend takes it", async () => {
  const more = { groupId: "g", hidden: true, effect: DEFAULT_WLED_EFFECT };
  await open([
    region("a", 100.1, 2000.7, more),
    region("b", 12300.3, 14000, more),
    region("c", 20000.9, 22000, { ...more, parentId: "a" })
  ]);
  const { release } = await grab(shown("b").element!, 215, [205, 1]);
  h.edits = 0;
  h.upserts = [];
  release();
  await act(async () => undefined);
  expect(h.edits).toBe(1);
  expect(h.upserts.map((r) => r.id).sort()).toEqual(["a", "b", "c"]);
  for (const r of h.upserts) RegionInputSchema.parse(JSON.parse(JSON.stringify(r)));
});

it("the song reopened after another page goes on where it was left, another song from its start", async () => {
  const regions = [region("a", 2000, 9000), region("b", 4000, 9000, { layer: 1 })];
  const ui = await open(regions, "left");
  act(() => h.ws.setTime(5));
  select("a"); // the playhead alone would select "b"
  h.ws.options.minPxPerSec = 80;
  h.ws.emit("scroll", 1, 2, 300, 1300);
  ui.unmount();
  const back = vi.fn();
  h.onCreate = (ws: any) => Object.assign(ws, { zoom: back, setScroll: back });
  const again = await open(regions, "left");
  expect(back.mock.calls).toEqual([[80], [300]]);
  expect(h.ws.getCurrentTime()).toBe(5);
  expect(store().selectedRegion?.id).toBe("a");
  again.unmount();
  await open(regions, "other");
  expect(h.ws.getCurrentTime()).toBe(0);
});

it("a region's name stays in view when its start is scrolled away", async () => {
  await open([region("a", 2000, 4000)]);
  expect((shown("a") as any).content.style.position).toBe("sticky");
});

it("Ctrl+A selects every region, not the window's texts", async () => {
  await open([region("a", 1000, 3000), region("b", 4000, 6000), region("c", 8000, 9000)]);
  select("b");
  const notPrevented = fireEvent.keyDown(window, { key: "a", ctrlKey: true });
  expect(notPrevented).toBe(false);
  expect([...store().selectedIds].sort()).toEqual(["a", "b", "c"]);
  expect(store().selectedRegion?.id).toBe("b");
});

it("Delete held down on a curve's point does not go on to its region", async () => {
  await open([region("a", 1000, 3000)]);
  select("a");
  fireEvent.keyDown(window, { code: "Delete", repeat: true });
  expect(store().ledRegions.a).toBeDefined();
  fireEvent.keyDown(window, { code: "Delete" });
  expect(store().ledRegions.a).toBeUndefined();
});

it("a link tag wider than its region cannot make the timeline longer than the song", async () => {
  await open([region("a", 59000, 60000)]);
  const box = h.ws.getWrapper().querySelector('[part="regions-container"]') as HTMLElement;
  expect(box.style.getPropertyValue("overflow-x")).toBe("clip");
});

it("Escape puts a dragged region back, and the release after it is no click", async () => {
  await open([region("a", 12000, 14000), region("b", 20000, 22000)]);
  act(() => store().setSelection(shown("a"), ["a", "b"]));
  await grab(shown("a").element!, 215, [205, 65]);
  expect(store().ledRegions.a.startMs).toBe(3000);
  h.upserts = [];
  fireEvent.keyDown(window, { code: "Escape" });
  const at = (id: string) => [store().ledRegions[id].startMs, shown(id).start * 1000];
  expect([at("a"), at("b")]).toEqual([
    [12000, 12000],
    [20000, 20000]
  ]);
  expect(store().selectedIds).toEqual(["a", "b"]); // the drag only, not the selection
  const clicked = vi.fn();
  h.ws.getWrapper().addEventListener("click", clicked);
  fireEvent.pointerMove(document, { clientX: 30, clientY: 10, pointerId: 1 });
  await new Promise((r) => setTimeout(r, 30)); // the plugin itself holds clicks back for 10 ms
  fireEvent.click(shown("a").element!);
  expect(clicked).not.toHaveBeenCalled();
  expect(at("a")).toEqual([12000, 12000]);
  fireEvent.pointerDown(document.body);
  fireEvent.click(shown("a").element!);
  expect(clicked).toHaveBeenCalledOnce();
});

it("Delete after one that removed a curve's point leaves the region until something is clicked", async () => {
  await open([region("a", 1000, 3000)]);
  select("a");
  notePointRemoved();
  fireEvent.keyDown(window, { code: "Delete" });
  expect(store().ledRegions.a).toBeDefined();
  fireEvent.pointerDown(document.body);
  fireEvent.keyDown(window, { code: "Delete" });
  expect(store().ledRegions.a).toBeUndefined();
});

it("Ctrl + arrows select the next and the previous region, from the playhead when none is", async () => {
  await open([
    region("c", 8000, 9000),
    region("a", 1000, 3000),
    region("b2", 4000, 6000, { layer: 1 }),
    region("b", 4000, 6000)
  ]);
  act(() => store().setSelectedRegion(null));
  const press = (code: string) => {
    fireEvent.keyDown(window, { code, ctrlKey: true });
    return store().selectedIds.join();
  };
  const right = Array.from({ length: 5 }, () => press("ArrowRight"));
  expect(right).toEqual(["a", "b", "b2", "c", "c"]);
  expect(press("ArrowLeft")).toBe("b2");
  expect(store().ledRegions.a.startMs).toBe(1000); // nothing moved
});

it("a song going back to where it was left sends no still frame to the strips", async () => {
  const regions = [region("a", 2000, 9000)];
  act(() => useWavesurferStore.setState({ livePreview: true }));
  const ui = await open(regions, "left2");
  h.frames = 0;
  act(() => h.ws.setTime(5));
  expect(h.frames).toBe(1); // control: a click shows it
  ui.unmount();
  h.frames = 0;
  await open(regions, "left2");
  expect(h.ws.getCurrentTime()).toBe(5);
  expect(h.frames).toBe(0);
  act(() => h.ws.setTime(6));
  expect(h.frames).toBe(1);
});

it("a region made by double-click gets a random color of its own", async () => {
  await open([]);
  const random = vi.spyOn(Math, "random");
  random.mockReturnValue(0);
  act(() => h.ws.emit("dblclick", 0.1, 0));
  random.mockReturnValue(0.5);
  act(() => h.ws.emit("dblclick", 0.5, 0));
  random.mockRestore();
  await act(async () => undefined);
  expect(h.upserts.map((r) => r.effect.col[0])).toEqual([
    [255, 0, 0],
    [0, 255, 255]
  ]);
});
