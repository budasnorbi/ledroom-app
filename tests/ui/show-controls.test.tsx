/** @vitest-environment jsdom */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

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
    looks: { useQuery: () => ({ data: [] }) },
    useUtils: () => ({})
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);
vi.mock("@render/utils/use-song-structure", () => ({
  useSongStructure: () => backend.structure
}));

const { SectionMarksButton } = await import("@render/components/SectionMarks");
const { WledEffectSelect } = await import("@render/components/WledEffectSelect");
const { useWavesurferStore } = await import("@render/store/wavesurfer.store");

describe("SectionMarksButton", () => {
  it("switches section marking on and off", async () => {
    render(<SectionMarksButton songId="1" />);
    await userEvent.click(screen.getByRole("button", { name: /Mark sections/ }));
    expect(useWavesurferStore.getState().sectionMarks).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: /Stop marking/ }));
    expect(useWavesurferStore.getState().sectionMarks).toBeNull();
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
