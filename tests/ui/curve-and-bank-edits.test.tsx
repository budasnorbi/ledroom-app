/** @vitest-environment jsdom */
import { effectAt, fitAutomation } from "@backend/nest/features/led/automation";
import { DEFAULT_WLED_EFFECT } from "@backend/nest/features/led/effect-defaults";
import type { Keyframe, Region } from "@backend/nest/features/led/led.types";
import { lookFromRegion } from "@backend/nest/features/led/look-library";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const NAMES = ["Solid", "Fest Strobe", "Fest Comet"];
const backend = vi.hoisted(() => ({
  looks: [] as unknown[],
  music: undefined as unknown,
  analyse: vi.fn(),
  upsert: vi.fn(async () => undefined)
}));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));
vi.mock("@render/utils/use-song-main-color", () => ({ useSongColors: () => null }));
vi.mock("@render/utils/show-device", () => ({
  useShowCatalog: () => ({ data: undefined }),
  fetchShowCatalog: async () => ({ effects: NAMES })
}));
vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    looks: { useQuery: () => ({ data: backend.looks, isLoading: false }) },
    saveLooks: { useMutation: () => ({ mutate: vi.fn() }) },
    musicPatterns: { useQuery: () => ({ data: backend.music }) },
    analyseSong: { useMutation: () => ({ mutate: backend.analyse }) },
    songSettings: { useQuery: () => ({ data: undefined }) },
    ledUpsertRegion: { useMutation: () => ({ mutate: backend.upsert }) },
    useUtils: () => ({ client: { ledUpsertRegion: { mutate: backend.upsert } } })
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);

const { AutomationLanes } = await import("@render/components/curve-lanes/AutomationLanes");
const { ALL_PARAMS, laneScale } = await import("@render/components/curve-lanes/lane-params");
const { EffectBank } = await import("@render/components/EffectBank");
const { useWavesurferStore } = await import("@render/store/wavesurfer.store");
const history = await import("@render/utils/region-history");
const { toast } = await import("sonner");

Element.prototype.setPointerCapture ??= () => undefined;
globalThis.ResizeObserver ??= class {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
};
/** 8 s song drawn 800 px wide. */
const ws = {
  on: () => () => undefined,
  getDuration: () => 8,
  getWrapper: () => ({ scrollWidth: 800 }),
  getScroll: () => 0,
  getWidth: () => 800,
  getCurrentTime: () => 0,
  isPlaying: () => false
};
const region = (
  id: string,
  startMs: number,
  endMs: number,
  extra: Partial<Region> = {}
): Region => ({
  id,
  songId: "s",
  label: id,
  startMs,
  endMs,
  effect: DEFAULT_WLED_EFFECT,
  ...extra
});
const load = (regions: Region[], selected: string) =>
  useWavesurferStore.setState({
    ws: ws as never,
    ledRegions: Object.fromEntries(regions.map((r) => [r.id, r])),
    selectedIds: [selected],
    selectedRegion: { id: selected } as never,
    bpm: 120,
    beatTimesMs: Array.from({ length: 17 }, (_, i) => i * 500),
    barTimesMs: [0, 2000, 4000, 6000],
    livePreview: false
  });
const stored = () => useWavesurferStore.getState().ledRegions;
const k = (t: number, v: number): Keyframe => ({ t, v, bend: 0 });
const lane = (box: HTMLElement, param: string) =>
  box.querySelectorAll("svg.overflow-visible")[ALL_PARAMS.indexOf(param as never)];
const fire = (on: EventTarget, type: string, x: number, y: number, button = 0) =>
  act(() => {
    const e = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button });
    on.dispatchEvent(Object.assign(e, { pointerId: 1 }));
  });

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

it("the end point of a curve still shapes the ramp after its region was moved", () => {
  // moved the way WavesurferPlayer does: seconds, then ms
  const before = region("a", 0, 1000, { automation: { ix: [k(0, 0), k(1000, 0)] } });
  let moved = before;
  for (let beat = 1; beat < 14 && moved.endMs - moved.startMs <= 1000; beat++) {
    const start = beat * 0.4687;
    moved = { ...before, startMs: start * 1000, endMs: (start + 1) * 1000 };
  }
  expect(moved.endMs - moved.startMs).toBeGreaterThan(1000);
  expect(moved.endMs - moved.startMs).toBeLessThan(1000.001);
  moved.automation = fitAutomation(before.automation!, before, moved);
  load([moved], "a");
  const { container } = render(<AutomationLanes />);
  const points = lane(container, "ix").querySelectorAll("[data-point]");
  const x = moved.endMs / 10;
  // the point on top at the region's end, dragged to 255
  const scale = laneScale("ix");
  fire(points[points.length - 1], "pointerdown", x, scale.toY(0));
  fire(points[points.length - 1], "pointermove", x, scale.toY(255));
  fire(window, "pointerup", x, scale.toY(255));
  const now = stored().a;
  expect(effectAt(now.effect, now.automation, 500).ix).toBeGreaterThan(100);
});

it("Delete after right-clicking the selected point away does not remove its neighbour", () => {
  const keys = [k(0, 0), k(1000, 50), k(2000, 100), k(3000, 150), k(4000, 200)];
  load([region("a", 0, 4000, { automation: { ix: keys } })], "a");
  const { container } = render(<AutomationLanes />);
  const point = (i: number) => lane(container, "ix").querySelector(`[data-point="${i}"]`)!;
  fire(point(1), "pointerdown", 100, 60);
  fire(window, "pointerup", 100, 60);
  // right-click deletes that same point: nothing is selected any more
  fire(point(1), "pointerdown", 100, 60, 2);
  fire(point(1), "contextmenu", 100, 60, 2);
  expect(stored().a.automation!.ix!.map((p) => p.t)).toEqual([0, 2000, 3000, 4000]);
  act(() => void fireEvent.keyDown(document.body, { code: "Delete" }));
  expect(stored().a.automation!.ix!.map((p) => p.t)).toEqual([0, 2000, 3000, 4000]);
});

it("keys in the list of curves from the music leave the selected point alone", () => {
  backend.music = {
    patterns: [{ id: "voice", label: "Voice", kind: "level", values: [0, 1, 0] }],
    complete: true,
    analysis: { available: true, running: false, error: null }
  };
  const bri = [k(0, 0), k(2000, 200), k(4000, 0)];
  load([region("a", 0, 4000, { automation: { bri } })], "a");
  const { container } = render(<AutomationLanes />);
  const svg = lane(container, "bri");
  fire(svg.querySelector('[data-point="1"]')!, "pointerdown", 200, 20);
  fire(window, "pointerup", 200, 20);
  // opened with Tab and Enter: no press lets the point go
  fireEvent.click(svg.parentElement!.querySelector('button[aria-label="Curve from the music"]')!);
  fireEvent.click(screen.getByText("Voice"));
  const slider = screen.getAllByRole("slider")[0];
  fireEvent.keyDown(slider, { code: "ArrowRight", key: "ArrowRight" });
  fireEvent.keyDown(screen.getByText("Voice"), { code: "Delete", key: "Delete" });
  expect(stored().a.automation!.bri).toEqual(bri);
  // back in the lane they are the point's again
  fireEvent.keyDown(document.body, { code: "Delete", key: "Delete" });
  expect(stored().a.automation!.bri).toHaveLength(2);
});

it("Right on an end point, which can't move sideways, leaves a linked copy linked", () => {
  load([region("a", 0, 4000), region("b", 4000, 8000, { parentId: "a" })], "b");
  const { container } = render(<AutomationLanes />);
  const point = lane(container, "ix").querySelector('[data-point="0"]')!;
  fire(point, "pointerdown", 400, 60);
  fire(window, "pointerup", 400, 60);
  act(() => void fireEvent.keyDown(document.body, { code: "ArrowRight" }));
  expect(stored().b.parentId).toBe("a");
});

it("Ctrl+Z after two looks in quick succession takes back only the second", async () => {
  backend.looks = ["Fest Strobe", "Fest Comet"].map((name, i) =>
    lookFromRegion(region("x", 0, 4000), { id: `${i}`, name, kind: "drop", effectName: name }, null)
  );
  load([region("a", 0, 4000)], "a");
  history.resetHistory();
  render(<EffectBank songId="s" />);
  fireEvent.keyDown(window, { code: "Digit1" });
  await waitFor(() => expect(stored().a.effect.fxName).toBe("Fest Strobe"));
  fireEvent.keyDown(window, { code: "Digit2" });
  await waitFor(() => expect(stored().a.effect.fxName).toBe("Fest Comet"));
  expect(toast).toHaveBeenLastCalledWith(expect.stringContaining("Ctrl+Z undoes it."));
  act(() => history.undo());
  history.stopHistory();
  expect(stored().a.effect.fxName).toBe("Fest Strobe");
});

it("a look's key pressed while a region is held waits, like the other keys", async () => {
  backend.looks = [
    lookFromRegion(
      region("x", 0, 4000),
      { id: "1", name: "S", kind: "drop", effectName: "Fest Strobe" },
      null
    )
  ];
  load([region("a", 0, 4000)], "a");
  render(<EffectBank songId="s" />);
  fireEvent.pointerDown(document.body);
  fireEvent.keyDown(window, { code: "Digit1" });
  await act(() => new Promise((r) => setTimeout(r, 5)));
  expect(stored().a.effect.fxName).toBeUndefined();
  fireEvent.pointerUp(document.body);
  fireEvent.keyDown(window, { code: "Digit1" });
  await waitFor(() => expect(stored().a.effect.fxName).toBe("Fest Strobe"));
});

it("the color band shows an eased blend, as the strip plays it", () => {
  const eased = [
    { t: 0, v: [255, 0, 0], bend: 1 },
    { t: 4000, v: [0, 0, 255], bend: 0 }
  ] as Keyframe[];
  const a = region("a", 0, 4000, { automation: { col0: eased } });
  load([a], "a");
  const { container } = render(<AutomationLanes />);
  // halfway the strip is still almost all red (blue 8 of 255); two plain stops draw purple there
  expect(effectAt(a.effect, a.automation, 2000).col[0][2]).toBeLessThan(10);
  expect(lane(container, "col0").querySelectorAll("stop").length).toBeGreaterThan(2);
});

it("adds a curve that follows the voice, one undo step, and offers to analyse an old song", async () => {
  const flat = (v: number) => new Array<number>(100).fill(v);
  const sound = (id: string) => ({
    id,
    label: id,
    kind: "level",
    values: [...flat(0), ...flat(1)]
  });
  backend.music = {
    patterns: ["Voice", "Bass notes", "Kick", "Hi-hat", "Loudness"].map(sound),
    complete: false,
    analysis: { available: true, running: false, error: null }
  };
  load([region("a", 0, 3980)], "a");
  render(<AutomationLanes />);
  // brightness, intensity, three customs and three colors; not on period, speed and direction
  const buttons = screen.getAllByRole("button", { name: "Curve from the music" });
  expect(buttons).toHaveLength(8);
  fireEvent.click(
    buttons[ALL_PARAMS.filter((p) => !["period", "sx", "dir"].includes(p)).indexOf("bri")]
  );
  expect(screen.queryByText("Loudness")).toBeNull();
  fireEvent.click(screen.getByText("More (1)"));
  expect(screen.getByText("Loudness")).toBeTruthy();
  fireEvent.click(screen.getByText("Voice"));
  expect(stored().a.automation).toBeUndefined(); // only shown so far
  expect(document.querySelector("polyline[stroke-dasharray]")).not.toBeNull();
  fireEvent.click(screen.getByText("Analyse this song"));
  expect(backend.analyse).toHaveBeenCalledWith({ songId: "s" });
  fireEvent.click(screen.getByText("Add as curve"));
  const { bri } = stored().a.automation!;
  expect(effectAt(DEFAULT_WLED_EFFECT, { bri }, 1000).bri).toBe(0);
  expect(effectAt(DEFAULT_WLED_EFFECT, { bri }, 3000).bri).toBe(255);
  expect(document.querySelector("polyline[stroke-dasharray]")).toBeNull();
  await waitFor(() => expect(backend.upsert).toHaveBeenCalled());
});

it("the curve from the music window clears the lane's curve, and offers that only with one", async () => {
  backend.music = {
    patterns: [{ id: "voice", label: "Voice", kind: "level", values: [0, 1, 0] }],
    complete: true,
    analysis: { available: true, running: false, error: null }
  };
  const ix = [k(0, 10), k(4000, 90)];
  load([region("a", 0, 4000, { automation: { bri: [k(0, 0), k(4000, 200)], ix } })], "a");
  const { container } = render(<AutomationLanes />);
  fireEvent.click(
    lane(container, "bri").parentElement!.querySelector(
      'button[aria-label="Curve from the music"]'
    )!
  );
  fireEvent.click(screen.getByText("Voice"));
  expect(document.querySelector("polyline[stroke-dasharray]")).not.toBeNull();
  fireEvent.click(screen.getByText("Clear curve"));
  expect(stored().a.automation).toEqual({ ix }); // the other lane keeps its curve
  expect(document.querySelector("polyline[stroke-dasharray]")).toBeNull();
  expect(screen.queryByText("Clear curve")).toBeNull();
  expect(screen.getByText("Voice")).toBeTruthy(); // still open, for another sound
  await waitFor(() => expect(backend.upsert).toHaveBeenCalled());
});

it("a curve edit undone, or its region deleted, right before the song closes stays so", async () => {
  for (const then of ["undone", "deleted"]) {
    const bri = [k(0, 0), k(2000, 100), k(4000, 0)];
    const before = region("a", 0, 4000, { automation: { bri } });
    load([before], "a");
    const { container, unmount } = render(<AutomationLanes />);
    const point = lane(container, "bri").querySelector('[data-point="1"]')!;
    fire(point, "contextmenu", 200, 20, 2);
    expect(stored().a.automation!.bri).toHaveLength(2);
    act(() => {
      if (then === "undone") useWavesurferStore.getState().setLedRegion(before);
      else useWavesurferStore.getState().removeLedRegion("a");
      useWavesurferStore.setState({ ws: null, ledRegions: {}, selectedRegion: null });
    });
    await new Promise((done) => setTimeout(done, 200));
    expect(backend.upsert.mock.calls, then).toEqual(then === "undone" ? [[before]] : []);
    vi.clearAllMocks();
    unmount();
  }
});

it("the lanes say why they are empty while the selected region is scrolled out of view", () => {
  load([region("a", 0, 1000)], "a");
  const hint = /out of view/;
  render(<AutomationLanes />);
  expect(screen.queryByText(hint)).toBeNull();
  cleanup();
  useWavesurferStore.setState({ ws: { ...ws, getScroll: () => 300 } as never });
  render(<AutomationLanes />);
  expect(screen.getByText(hint)).toBeTruthy();
});
