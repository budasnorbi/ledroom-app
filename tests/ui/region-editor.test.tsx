/** @vitest-environment jsdom */
import type { Region } from "@backend/nest/features/led/led.types";
import { steadyTempo } from "@backend/nest/features/led/tempo";
import { splitRegion } from "@render/utils/region-split";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

// the device's effect list (names, fxdata) and the backend calls, as fakes
const EFFECTS = ["Solid", "Fest Strobe", "Fest Laser", "Beat Breathe"];
const FXDATA = [
  "",
  "Fest Strobe@Rate (no clock),Duty,Decay,,,Palette;Flash,Bg;!;1;sx=200,ix=40,c1=0",
  "Fest Laser@Rate (no clock),Width,Tail,,,Palette,From center;A,Bg,B;!;1;sx=200,ix=16,c1=96",
  "Beat Breathe@;!,!;!;01"
];
const backend = vi.hoisted(() => ({
  upsert: vi.fn(),
  preview: vi.fn(async () => undefined),
  structure: null as unknown,
  songColors: null as number[][] | null,
  health: [] as unknown[],
  groups: [{ id: "left", name: "Left wall", onStage: true }],
  toast: vi.fn(),
  devices: [
    { id: "d1", name: "Left strip" },
    { id: "d2", name: "Right strip" }
  ]
}));
vi.mock("sonner", () => ({ toast: Object.assign(backend.toast, { error: vi.fn() }) }));
vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    wledListDevices: { useQuery: () => ({ data: backend.devices }) },
    stripGroups: { useQuery: () => ({ data: backend.groups }) },
    wledHealth: { useQuery: () => ({ data: backend.health }) },
    wledGetCatalog: {
      useQuery: () => ({
        data: {
          effects: EFFECTS,
          fxdata: FXDATA,
          is2D: false,
          palettes: ["Default"],
          segments: [
            { id: 0, start: 0, stop: 144, name: "" },
            { id: 1, start: 144, stop: 288, name: "" }
          ]
        },
        isLoading: false,
        isError: false
      })
    },
    songSettings: {
      useQuery: () => ({ data: { songId: "s", palette: backend.songColors } })
    },
    ledUpsertRegion: { useMutation: () => ({ mutate: backend.upsert }) },
    useUtils: () => ({ client: { ledPreviewAt: { mutate: backend.preview } } })
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);

vi.mock("@render/utils/use-song-main-color", () => ({
  useSongColors: () => backend.songColors
}));

vi.mock("@render/utils/use-song-structure", () => ({
  cachedSongStructure: () => backend.structure
}));

const { RegionEditor } = await import("@render/components/RegionEditor");
const { useWavesurferStore } = await import("@render/store/wavesurfer.store");

const region = (over: Partial<Region> = {}): Region => ({
  id: "r1",
  songId: "s",
  label: "Drop 1",
  startMs: 0,
  endMs: 8000,
  effect: {
    fx: 1,
    sx: 200,
    ix: 40,
    c1: 0,
    c2: 0,
    c3: 0,
    o1: false,
    o2: false,
    o3: false,
    pal: 0,
    col: [
      [255, 0, 0],
      [0, 0, 0],
      [0, 0, 255]
    ],
    clock: true,
    period: 1
  },
  ...over
});

/** The editor for the store's version of a region (it re-renders on store changes, like the app). */
function Editor({ id }: { id: string }) {
  const r = useWavesurferStore((s) => s.ledRegions[id]);
  return r ? <RegionEditor region={r} /> : null;
}

function show(...regions: Region[]) {
  useWavesurferStore.setState({
    ledRegions: Object.fromEntries(regions.map((r) => [r.id, r])),
    bpm: 120,
    livePreview: false,
    ws: null
  });
  return render(<Editor id={regions[0].id} />);
}

const frame = () => act(() => new Promise((r) => requestAnimationFrame(() => r(undefined))));
const current = (id = "r1") => useWavesurferStore.getState().ledRegions[id];

describe("RegionEditor", () => {
  beforeEach(async () => {
    await frame(); // a dropdown's pick in the test before takes the focus a frame later
    backend.upsert.mockReset();
    backend.preview.mockClear();
    backend.toast.mockReset();
  });

  it("gives a plain region the song's colors with its first effect, not a later one", async () => {
    backend.songColors = [[255, 60, 170], [110, 0, 255]]; // prettier-ignore
    const plain = region();
    show({ ...plain, effect: { ...plain.effect, fx: 0 } });
    const pick = async (name: string) => {
      await userEvent.click(screen.getByLabelText("Effect"));
      await userEvent.click(await screen.findByRole("option", { name: new RegExp(name) }));
    };
    await pick("Laser");
    const song = [[255, 60, 170], [0, 0, 0], [110, 0, 255]]; // prettier-ignore
    expect(current().effect).toMatchObject({ fx: 2, col: song });
    const green = [[0, 255, 0], [0, 0, 0], [0, 0, 0]] as Region["effect"]["col"]; // prettier-ignore
    act(() =>
      useWavesurferStore
        .getState()
        .setLedRegion({ ...current(), effect: { ...current().effect, col: green } })
    );
    await pick("Strobe");
    expect(current().effect).toMatchObject({ fx: 1, col: green });
    backend.songColors = null;
  });

  it("shows only name, strips and layer while an arrangement is checked", () => {
    render(<RegionEditor region={region({ layer: 1 })} arrangement />);
    const labels = [...document.querySelectorAll("label")].map((l) => l.textContent ?? "");
    expect(labels.map((t) => /^(Name|Strips|Layer)/.exec(t)?.[0])).toEqual([
      "Name",
      "Strips",
      "Layer"
    ]);
  });

  it("shows the fields in order: name, effect, strips, spread, layer", () => {
    show(region());
    const labels = [...document.querySelectorAll("label")].map((l) => l.textContent ?? "");
    const order = ["Name", "Effect", "Strips", "Spread", "Layer"].map((name) =>
      labels.findIndex((t) => t.startsWith(name))
    );
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("lets an effect flow through the strips, saves it, and offers a longer cycle", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    show(region());
    const spread = screen.getByRole("combobox", { name: "Spread" });
    await userEvent.selectOptions(spread, "flow");
    expect(current().spread).toBe("flow");
    act(() => void vi.advanceTimersByTime(1000));
    expect(backend.upsert).toHaveBeenCalledWith(expect.objectContaining({ spread: "flow" }));

    // the period stays as it is until the offer is taken
    expect(current().effect.period).toBe(1);
    act(() => backend.toast.mock.calls[0][1].action.onClick());
    expect(current()).toMatchObject({ spread: "flow", effect: { period: 4 } });

    await userEvent.selectOptions(spread, "each");
    expect(current().spread).toBeUndefined();
    vi.useRealTimers();
  });

  it("a new speed for the second half of a split region starts on the bars", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const beats = Array.from({ length: 32 }, (_, i) => i * 500);
    const whole = region({ effect: { ...region().effect, phase: 0 } });
    const [, right] = splitRegion(whole, 3000, steadyTempo(500), "b");
    useWavesurferStore.setState({ beatTimesMs: beats, barTimesMs: [0] });
    show(right);
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Spread" }), "flow");
    act(() => backend.toast.mock.calls[0][1].action.onClick());
    // six beats in: halfway a cycle of 4 beats
    expect(current("b").effect).toMatchObject({ period: 4, phase: 0.5 });
    expect(current("b").effect.startCycle).toBeUndefined();
    useWavesurferStore.setState({ beatTimesMs: [], barTimesMs: [] });
    vi.useRealTimers();
  });

  it("puts a region on a strip group, and a linked copy keeps its link", async () => {
    const original = region({ id: "r0", startMs: 20000, endMs: 28000 });
    show(region({ parentId: "r0" }), original);
    const strips = screen.getByRole("combobox", { name: "Strips" });
    await userEvent.selectOptions(strips, "Left wall");
    expect(current()).toMatchObject({ stripGroup: "left", parentId: "r0" });
    expect(current("r0").stripGroup).toBeUndefined();
    expect(screen.queryByText("plays on all")).not.toBeInTheDocument();
    cleanup();
    show(region({ stripGroup: "gone" }));
    expect(screen.getByText("plays on all")).toBeInTheDocument();
  });

  it("gives the keys back to the player after a pick, not while arrows step through", async () => {
    show(region());
    const strips = screen.getByRole("combobox", { name: "Strips" });
    strips.focus();
    fireEvent.keyDown(strips, { key: "ArrowRight" });
    fireEvent.change(strips, { target: { value: "left" } });
    await frame();
    expect(document.activeElement).toBe(strips);
    fireEvent.pointerDown(strips);
    fireEvent.change(strips, { target: { value: "" } });
    await frame();
    expect(document.activeElement).not.toBe(strips);
  });

  it("says when an effect or a strip's firmware can't be spread", () => {
    backend.health = [{ name: "Left strip", connected: true, windows: false }];
    show(region({ spread: "flow" }));
    expect(screen.getByText("old firmware")).toBeInTheDocument();
    cleanup();
    show(region({ spread: "flow", effect: { ...region().effect, clock: false } }));
    expect(screen.getByText("this effect can't")).toBeInTheDocument();
    backend.health = [];
  });

  it("a spread undone right before the song closes stays undone", async () => {
    const before = region();
    show(before);
    const ws = { getDuration: () => 60, setTime: vi.fn(), isPlaying: () => false };
    act(() => useWavesurferStore.setState({ ws: ws as never }));
    await userEvent.selectOptions(screen.getByLabelText("Spread"), "flow");
    expect(current().spread).toBe("flow");
    act(() => {
      useWavesurferStore.getState().setLedRegion(before);
      useWavesurferStore.setState({ ws: null, ledRegions: {} });
    });
    await vi.waitFor(() => expect(backend.upsert).toHaveBeenCalled());
    expect(backend.upsert.mock.lastCall![0].spread).toBeUndefined();
  });

  it("renames a region but won't save an empty name", async () => {
    show(region());
    const name = screen.getByDisplayValue("Drop 1");
    await userEvent.clear(name);
    expect(screen.getByText("Name (required)")).toBeInTheDocument();
    expect(current().label).toBe("Drop 1");
    await userEvent.type(name, "Big drop");
    await userEvent.tab();
    expect(current().label).toBe("Big drop");
  });
});

it("keeps the editor's room after a restart: the first click must not move the waveform", async () => {
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(134);
  vi.doMock("@render/plugins", () => ({ PluginSlot: () => null }));
  const start = async () => {
    vi.resetModules();
    const { SelectedRegionEditor } = await import("@render/components/RegionEditor");
    const { useWavesurferStore: fresh } = await import("@render/store/wavesurfer.store");
    return { SelectedRegionEditor, fresh };
  };
  const first = await start();
  first.fresh.setState({ ledRegions: { r1: region() }, selectedRegion: { id: "r1" } as never });
  render(<first.SelectedRegionEditor />);
  cleanup();
  const { SelectedRegionEditor } = await start();
  render(<SelectedRegionEditor />);
  expect(screen.getByText("Select a region to edit it.").style.minHeight).toBe("134px");
});
