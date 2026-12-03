/** @vitest-environment jsdom */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const backend = vi.hoisted(() => ({
  stems: { data: undefined as unknown, isFetched: true },
  song: { data: undefined as unknown },
  devices: { data: [{ id: "d1", name: "Strip" }] as unknown },
  catalog: { data: undefined as unknown, isError: false },
  analysis: { data: null as unknown, isLoading: false },
  structure: null as unknown
}));
vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    songStems: { useQuery: () => backend.stems },
    songMarks: { useQuery: () => ({ data: null, isFetched: true }) },
    getSong: { useQuery: () => backend.song },
    wledListDevices: { useQuery: () => backend.devices },
    wledGetCatalog: { useQuery: () => backend.catalog },
    songAnalysis: { useQuery: () => backend.analysis },
    showDirectorAvailable: { useQuery: () => ({ data: false }) },
    looks: { useQuery: () => ({ data: [] }) },
    directShow: { useMutation: () => ({ mutateAsync: vi.fn() }) },
    useUtils: () => ({})
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);
vi.mock("@render/utils/use-song-structure", () => ({
  useSongStructure: () => backend.structure
}));

const { GenerateShowButton } = await import("@render/components/GenerateShowButton");
const { WledEffectSelect } = await import("@render/components/WledEffectSelect");
const { useWavesurferStore } = await import("@render/store/wavesurfer.store");

describe("GenerateShowButton", () => {
  const button = () => screen.getByRole("button", { name: /Generate/ });
  const tooltip = () => button().parentElement!.getAttribute("title");

  beforeEach(() => {
    backend.song = {
      data: { ID: "1", Title: "Song", Length: 200, beatGrid: { beats: [] }, encoderDelayMs: 0 }
    };
    backend.devices = { data: [{ id: "d1", name: "Strip" }] };
    backend.catalog = { data: { effects: ["Solid"], fxdata: [""], palettes: [] }, isError: false };
    backend.analysis = { data: null, isLoading: false };
    backend.structure = { kind: [], energy: [] };
  });

  it("is ready when everything is loaded", () => {
    render(<GenerateShowButton songId="1" />);
    expect(button()).toBeEnabled();
    expect(tooltip()).toMatch(/Replace this song's regions/);
  });

  it("switches section marking from its menu", async () => {
    render(<GenerateShowButton songId="1" />);
    await userEvent.click(screen.getByRole("button", { name: "More ways to generate" }));
    await userEvent.click(screen.getByRole("button", { name: /Mark sections/ }));
    expect(useWavesurferStore.getState().sectionMarks).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "More ways to generate" }));
    await userEvent.click(screen.getByRole("button", { name: /Stop marking/ }));
    expect(useWavesurferStore.getState().sectionMarks).toBeNull();
  });

  it.each([
    ["the song", () => (backend.song = { data: undefined }), "Loading the song…"],
    ["a strip", () => (backend.devices = { data: [] }), "Add a strip on the Stage first"],
    [
      "an unreachable strip",
      () => (backend.catalog = { data: undefined, isError: true }),
      "Waiting for the strip's effect list (strip unreachable, retrying)"
    ],
    ["the analysis", () => (backend.structure = null), "Analysing the song's audio…"],
    [
      "AudioMuse",
      () => (backend.analysis = { data: undefined, isLoading: true }),
      "Looking up the song's AudioMuse data…"
    ]
  ])("waits for %s and says why", (_, setup, reason) => {
    setup();
    render(<GenerateShowButton songId="1" />);
    expect(button()).toBeDisabled();
    expect(tooltip()).toBe(reason);
  });
});

describe("WledEffectSelect", () => {
  const effects = [
    { id: 0, name: "Solid", label: "Solid" },
    { id: 1, name: "Fest Strobe", label: "Fest Strobe" },
    { id: 2, name: "Fest Laser", label: "Fest Laser" },
    { id: 3, name: "Beat Breathe", label: "Beat Breathe" },
    { id: 4, name: "Fireworks", label: "Fireworks" }
  ];
  const fxdata = effects.map(() => "");

  it("offers beat-synced effects without the Fest prefix, plus Solid", async () => {
    render(<WledEffectSelect effects={effects} fxdata={fxdata} value={0} onChange={() => {}} />);
    await userEvent.click(screen.getByPlaceholderText("Search effects…"));
    expect(await screen.findByRole("option", { name: /^Strobe/ })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /^Laser/ })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /Fireworks/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /Fest/ })).not.toBeInTheDocument();
    // Glow covers Beat Breathe: left out
    expect(screen.queryByRole("option", { name: /^Beat Breathe/ })).not.toBeInTheDocument();
  });

  it("still lists a covered effect while the region uses it", async () => {
    render(<WledEffectSelect effects={effects} fxdata={fxdata} value={3} onChange={() => {}} />);
    await userEvent.click(screen.getByPlaceholderText("Search effects…"));
    expect(await screen.findByRole("option", { name: /^Beat Breathe/ })).toBeInTheDocument();
  });

  it("keeps a region's stock effect listed as not beat-synced", async () => {
    render(<WledEffectSelect effects={effects} fxdata={fxdata} value={4} onChange={() => {}} />);
    await userEvent.click(screen.getByPlaceholderText("Search effects…"));
    expect(await screen.findByText("Current (not beat-synced)")).toBeInTheDocument();
  });

  it("searches and picks an effect", async () => {
    const onChange = vi.fn();
    render(<WledEffectSelect effects={effects} fxdata={fxdata} value={0} onChange={onChange} />);
    const input = screen.getByPlaceholderText("Search effects…");
    await userEvent.click(input);
    await userEvent.clear(input);
    await userEvent.type(input, "las");
    expect(screen.queryByRole("option", { name: /^Strobe/ })).not.toBeInTheDocument();
    await userEvent.click(await screen.findByRole("option", { name: /^Laser/ }));
    expect(onChange).toHaveBeenCalledWith(2);
  });
});
