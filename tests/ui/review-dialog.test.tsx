/** @vitest-environment jsdom */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const backend = vi.hoisted(() => ({
  songs: [] as { ID: string; Title: string | null; ImagePath: null }[],
  songsLoading: false,
  counts: {} as Record<string, number>,
  settings: [] as { songId: string; review?: string; note?: string }[],
  catalog: { effects: ["Solid"], fxdata: [""], palettes: [] } as unknown,
  runBatch: vi.fn(async () => undefined)
}));
vi.mock("@render/utils/show-batch", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runBatch: backend.runBatch
}));
vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    useUtils: () => ({
      ledRegionCounts: { invalidate: vi.fn() },
      listSongSettings: { invalidate: vi.fn() }
    }),
    getSongsList: {
      useQuery: () => ({
        data: backend.songsLoading ? undefined : backend.songs,
        isLoading: backend.songsLoading
      })
    },
    ledRegionCounts: { useQuery: () => ({ data: backend.counts }) },
    listSongSettings: { useQuery: () => ({ data: backend.settings }) },
    wledListDevices: { useQuery: () => ({ data: [{ id: "dev" }] }) },
    wledGetCatalog: { useQuery: () => ({ data: backend.catalog }) }
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);

const { ReviewDialog } = await import("@render/components/ReviewDialog");
const { useBatchStore } = await import("@render/store/batch.store");

const song = (ID: string, Title: string) => ({ ID, Title, ImagePath: null });
const list = () => screen.getByRole("list");
const titles = () =>
  within(list())
    .queryAllByRole("button")
    .map((b) => b.textContent);

describe("ReviewDialog", () => {
  beforeEach(() => {
    backend.songs = [song("1", "Opening Track"), song("2", "Peak Time"), song("3", "Closing")];
    backend.songsLoading = false;
    backend.counts = { "1": 8, "2": 5 };
    backend.settings = [
      { songId: "1", review: "approved" },
      { songId: "2", review: "redo", note: "more strobe" }
    ];
    useBatchStore.setState({ running: false, total: 0, done: 0, failures: [], controller: null });
  });

  it("opens on the shows waiting for review and counts every state", () => {
    backend.settings = [{ songId: "1", review: "approved" }];
    render(<ReviewDialog openSongId={null} onOpen={() => {}} />);
    // song 2 has regions and no review yet
    expect(titles()).toEqual(["Peak TimeTo review"]);
    expect(screen.getByRole("radio", { name: "All 3" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Approved 1" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "No show 1" })).toBeInTheDocument();
  });

  it("filters by review state and shows a redo note", async () => {
    render(<ReviewDialog openSongId={null} onOpen={() => {}} />);
    await userEvent.click(screen.getByRole("radio", { name: "Redo 1" }));
    expect(titles()).toEqual(["Peak Timemore strobeRedo"]);
  });

  it("finds songs by title, whatever the case, within the chosen state", async () => {
    render(<ReviewDialog openSongId={null} onOpen={() => {}} />);
    await userEvent.click(screen.getByRole("radio", { name: "All 3" }));
    await userEvent.type(screen.getByRole("searchbox", { name: "Search songs" }), "  peak ");
    expect(titles()).toEqual(["Peak Timemore strobeRedo"]);

    // the state filter still applies
    await userEvent.click(screen.getByRole("radio", { name: "Approved 1" }));
    expect(titles()).toEqual([]);
    expect(list()).toHaveTextContent('No songs match "peak".');
  });

  it("says when a state has no songs, and when the library is still loading", () => {
    backend.settings = [];
    backend.counts = {};
    const { unmount } = render(<ReviewDialog openSongId={null} onOpen={() => {}} />);
    expect(list()).toHaveTextContent("No songs here.");
    unmount();

    backend.songsLoading = true;
    render(<ReviewDialog openSongId={null} onOpen={() => {}} />);
    expect(list()).toHaveTextContent("Loading the library…");
  });

  it("finds songs by artist too, and shows the artist", async () => {
    backend.songs = [
      { ...song("1", "Around the World"), Artist: "Daft Punk" },
      { ...song("2", "Peak Time"), Artist: null }
    ] as typeof backend.songs;
    render(<ReviewDialog openSongId={null} onOpen={() => {}} />);
    await userEvent.click(screen.getByRole("radio", { name: "All 2" }));
    await userEvent.type(screen.getByRole("searchbox"), "punk around");
    expect(titles()).toEqual(["Around the World · Daft PunkApproved"]);
  });

  it("opens the song that is clicked", async () => {
    const onOpen = vi.fn();
    render(<ReviewDialog openSongId={null} onOpen={onOpen} />);
    await userEvent.click(screen.getByRole("radio", { name: "All 3" }));
    await userEvent.click(screen.getByRole("button", { name: /Closing/ }));
    expect(onOpen).toHaveBeenCalledWith(backend.songs[2]);
  });

  it("says so when the list is cut off, instead of silently hiding songs", async () => {
    backend.songs = Array.from({ length: 620 }, (_, i) => song(String(i + 10), `Track ${i}`));
    backend.counts = {};
    backend.settings = [];
    render(<ReviewDialog openSongId={null} onOpen={() => {}} />);
    await userEvent.click(screen.getByRole("radio", { name: "All 620" }));
    expect(titles()).toHaveLength(500);
    expect(screen.getByText(/Showing the first 500 of 620 songs/)).toBeInTheDocument();

    await userEvent.type(screen.getByRole("searchbox"), "Track 61");
    // every word counts on its own: Track 61, 161 … 561 and 610 … 619
    expect(titles()).toHaveLength(16);
    expect(screen.queryByText(/Showing the first/)).not.toBeInTheDocument();
    // 500 rows re-rendered per typed key: slow in jsdom while the whole suite runs
  }, 20_000);

  it("queues songs without a show or marked for redo, not the open one", () => {
    render(<ReviewDialog openSongId="3" onOpen={() => {}} />);
    // song 2 (redo); song 3 has no show but is open in the editor; song 1 is approved
    expect(screen.getByRole("button", { name: "Generate 1 shows" })).toBeEnabled();
  });

  it("never counts past the last song while a run finishes", () => {
    useBatchStore.setState({ running: true, total: 5, done: 5 });
    render(<ReviewDialog openSongId={null} onOpen={() => {}} />);
    expect(screen.getByText("Generating 5 of 5…")).toBeInTheDocument();
  });

  it("shows the song being generated and stops on request", async () => {
    const stop = vi.fn();
    useBatchStore.setState({ running: true, total: 5, done: 2, stop });
    render(<ReviewDialog openSongId={null} onOpen={() => {}} />);
    expect(screen.getByText("Generating 3 of 5…")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(stop).toHaveBeenCalled();
  });

  it("sums up the last run with its failures by song title", () => {
    useBatchStore.setState({
      running: false,
      total: 3,
      done: 3,
      failures: [{ songId: "3", error: "No beat grid (analyse it in rekordbox)" }]
    });
    render(<ReviewDialog openSongId={null} onOpen={() => {}} />);
    expect(screen.getByText("Last run: 2 of 3 generated, 1 failed")).toBeInTheDocument();
    expect(screen.getByText("Closing: No beat grid (analyse it in rekordbox)")).toBeInTheDocument();
  });
});
