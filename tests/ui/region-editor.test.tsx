/** @vitest-environment jsdom */
import type { Region } from "@backend/nest/features/led/led.types";
import { act, render, screen, within } from "@testing-library/react";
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
  preview: vi.fn(),
  recordEdits: vi.fn(),
  structure: null as unknown,
  devices: [
    { id: "d1", name: "Left strip" },
    { id: "d2", name: "Right strip" }
  ]
}));
vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    wledListDevices: { useQuery: () => ({ data: backend.devices }) },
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
    ledUpsertRegion: { useMutation: () => ({ mutate: backend.upsert }) },
    recordEdits: { useMutation: () => ({ mutate: backend.recordEdits }) },
    useUtils: () => ({}),
    wledPreview: { useMutation: () => ({ mutate: backend.preview }) }
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);

vi.mock("@render/utils/use-song-main-color", () => ({
  useSongColors: () => null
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
  deviceId: "d1",
  segId: 0,
  allStrips: false,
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

const current = (id = "r1") => useWavesurferStore.getState().ledRegions[id];

describe("RegionEditor", () => {
  beforeEach(() => {
    backend.upsert.mockReset();
    backend.preview.mockReset();
  });

  it("shows the fields in order: name, effect, period, strip, segment", () => {
    show(region());
    const labels = [...document.querySelectorAll("label")].map((l) => l.textContent ?? "");
    const order = ["Name", "Effect", "Period", "Strip", "Segment"].map((name) =>
      labels.findIndex((t) => t.startsWith(name))
    );
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("copies the region's ID, a linked copy's own one", async () => {
    const user = userEvent.setup();
    show(region({ id: "copy-1234567890", parentId: "r0" }), region({ id: "r0" }));
    await user.click(screen.getByRole("button", { name: "#copy-123" }));
    expect(await navigator.clipboard.readText()).toBe("copy-1234567890");
  });

  it("sends a region to all strips: the strip picker goes, and the change is saved", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    show(region());
    expect(screen.getByText("Strip")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("switch", { name: /all strips/i }));
    expect(current().allStrips).toBe(true);
    expect(screen.queryByText("Strip")).not.toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(1000));
    expect(backend.upsert).toHaveBeenCalledWith(expect.objectContaining({ allStrips: true }));
    vi.useRealTimers();
  });

  it("plays a region on all segments: the segment picker goes, and the change is saved", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    show(region());
    expect(screen.getByText("Segment")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("switch", { name: /all segments/i }));
    expect(current().allSegments).toBe(true);
    expect(screen.queryByText("Segment")).not.toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(1000));
    expect(backend.upsert).toHaveBeenCalledWith(expect.objectContaining({ allSegments: true }));
    vi.useRealTimers();
  });

  it("won't send a region to all strips over another strip's region", async () => {
    show(
      region(),
      region({ id: "r2", deviceId: "d2", startMs: 4000, endMs: 12000, label: "Other" })
    );
    expect(screen.getByText("All strips (occupied)")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("switch", { name: /all strips/i }));
    expect(current().allStrips).toBe(false);
  });

  it("marks strips and segments taken by overlapping regions", () => {
    show(region(), region({ id: "r2", segId: 1, startMs: 2000, endMs: 6000, label: "Other" }));
    const segment = screen
      .getAllByRole("combobox")
      .find((c) => within(c).queryByText(/Segment 1/))!;
    expect(within(segment).getByText(/Segment 1 .*occupied/)).toBeInTheDocument();
  });

  it("sets a straight period and drops a period curve", async () => {
    show(
      region({
        automation: {
          period: [
            { t: 0, v: 0, bend: 0 },
            { t: 4000, v: -2, bend: 0 }
          ]
        }
      })
    );
    const period = screen.getAllByRole("combobox").find((c) => within(c).queryByText("1 bar"))!;
    expect((period as HTMLSelectElement).value).toBe("curve");
    await userEvent.selectOptions(period, within(period).getByText("1 bar"));
    expect(current().effect.period).toBe(4);
    expect(current().automation?.period).toBeUndefined();
  });

  it("fits the period to the region and keeps it fitted", async () => {
    show(region({ endMs: 8000 })); // 16 beats at 120 BPM
    const period = screen.getAllByRole("combobox").find((c) => within(c).queryByText("1 bar"))!;
    await userEvent.selectOptions(period, within(period).getByText(/Region ÷ 4/));
    expect(current().effect.periodFit).toBe(4);
    expect(current().effect.period).toBeCloseTo(4);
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

  it("counts an effect swap as replaced and chosen for the music under the region", async () => {
    // 16 beats at 120 BPM, all drop
    backend.structure = { kind: new Array(16).fill("drop") };
    useWavesurferStore.setState({
      songEnergy: {
        beatMs: Array.from({ length: 16 }, (_, i) => i * 500),
        energy: [],
        structure: backend.structure as never
      }
    });
    show(region());
    await userEvent.click(screen.getByPlaceholderText("Search effects…"));
    await userEvent.click(await screen.findByRole("option", { name: /^Laser/ }));
    expect(backend.recordEdits).toHaveBeenCalledWith([
      { kind: "drop", as: "replaced", effect: "Fest Strobe" },
      { kind: "drop", as: "chosen", effect: "Fest Laser" }
    ]);
  });
});
