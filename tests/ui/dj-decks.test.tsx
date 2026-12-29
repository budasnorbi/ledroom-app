/** @vitest-environment jsdom */
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

// tRPC hooks of the component, replaced by fakes (no backend in tests)
const trpcMock = vi.hoisted(() => ({
  djState: { data: undefined as unknown },
  mutate: vi.fn(),
  invalidate: vi.fn(),
  readSongs: vi.fn(),
  readCounts: vi.fn(),
  catalog: undefined as unknown
}));
vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    useUtils: () => ({
      djState: { invalidate: trpcMock.invalidate },
      ledRegionCounts: { invalidate: trpcMock.readCounts },
      getSongsList: { invalidate: trpcMock.readSongs },
      listSongSettings: { invalidate: vi.fn() },
      client: { ledPlay: { mutate: vi.fn() } }
    }),
    djState: { useQuery: () => ({ data: trpcMock.djState.data }) },
    djSetEnabled: { useMutation: () => ({ mutate: trpcMock.mutate }) },
    getSongsList: { useQuery: () => ({ data: [{ ID: "42", Title: "Opening Track" }] }) },
    // song 42 has a show, song 7 hasn't
    ledRegionCounts: { useQuery: () => ({ data: { "42": 12 } }) },
    noShowReason: {
      useQuery: ({ songId }: { songId: string }) => ({
        data: { text: `Making the show of ${songId} failed: no phrases`, failed: true }
      })
    },
    showDoubts: {
      useQuery: () => ({ data: { "8": ["arrangement at bar 5: the voice comes in"] } })
    },
    wledListDevices: { useQuery: () => ({ data: [{ id: "dev" }] }) },
    wledGetCatalog: { useQuery: () => ({ data: trpcMock.catalog }) }
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);

const { DjDecks } = await import("@render/components/DjDecks");
const { NoShowNote } = await import("@render/components/NoShowNote");
const { useWavesurferStore } = await import("@render/store/wavesurfer.store");
const { useDjStore, deckTimeMs } = await import("@render/store/dj.store");

const push = (over: Partial<DjDecksPush> = {}): DjDecksPush => ({
  connected: true,
  decks: [
    {
      songId: "42",
      timeMs: 65_400,
      readMs: 65_400,
      bpm: 128,
      playing: false,
      fader: 0.75,
      rate: 1
    },
    { songId: "7", timeMs: 1000, readMs: 1000, bpm: 124.5, playing: false, fader: 0, rate: 1 }
  ],
  ...over
});

describe("DjDecks", () => {
  let onDjDecks: ((s: DjDecksPush) => void) | undefined;

  beforeEach(() => {
    useDjStore.setState({ enabled: false, decks: null, receivedAt: 0 });
    trpcMock.djState.data = { enabled: false, connected: false, decks: [null, null] };
    trpcMock.mutate.mockReset();
    trpcMock.catalog = undefined;
    onDjDecks = undefined;
    (window as unknown as { electron: unknown }).electron = {
      onDjDecks: (cb: (s: DjDecksPush) => void) => {
        onDjDecks = cb;
        return () => (onDjDecks = undefined);
      }
    };
  });

  it("shows only the switch while DJ mode is off", () => {
    render(<DjDecks />);
    expect(screen.getByRole("button", { name: /DJ mode/ })).toBeInTheDocument();
    expect(screen.queryByText("Opening Track")).not.toBeInTheDocument();
  });

  it("asks the backend to switch DJ mode on", async () => {
    render(<DjDecks />);
    await userEvent.click(screen.getByRole("button", { name: /DJ mode/ }));
    expect(trpcMock.mutate).toHaveBeenCalledWith({ enabled: true }, expect.anything());
  });

  it("waits for rekordbox when it is not running", () => {
    trpcMock.djState.data = { enabled: true, connected: false, decks: [null, null] };
    render(<DjDecks />);
    expect(screen.getByText("waiting for rekordbox…")).toBeInTheDocument();
  });

  it("shows both decks from the pushed state", () => {
    trpcMock.djState.data = { enabled: true, connected: false, decks: [null, null] };
    render(<DjDecks />);
    act(() => onDjDecks!(push()));
    expect(screen.getByText("Opening Track")).toBeInTheDocument();
    expect(screen.getByText("7")).toBeInTheDocument(); // unknown song: its id
    expect(screen.getByText("1:05.4")).toBeInTheDocument();
    expect(screen.getByText("124.5")).toBeInTheDocument();
    const faders = screen.getAllByTitle("channel fader");
    expect((faders[0].firstChild as HTMLElement).style.height).toBe("75%");
  });

  it("reads the song list again for a new track on a deck, once", () => {
    trpcMock.readSongs.mockClear();
    trpcMock.djState.data = { enabled: true, connected: false, decks: [null, null] };
    render(<DjDecks />);
    act(() => onDjDecks!(push())); // song 7 is not in the list
    expect(trpcMock.readSongs).toHaveBeenCalledTimes(1);
    act(() => onDjDecks!(push({ decks: [push().decks[1], null] })));
    act(() => onDjDecks!(push()));
    expect(trpcMock.readSongs).toHaveBeenCalledTimes(1);
  });
});

describe("deckTimeMs (renderer)", () => {
  it("moves a playing deck on from when the push arrived, at its rate", () => {
    useDjStore.setState({ decks: push(), receivedAt: 1000 });
    useDjStore.setState({
      decks: { connected: true, decks: [{ ...push().decks[0]!, playing: true, rate: 1.02 }, null] }
    });
    expect(deckTimeMs(0, 1200)).toBeCloseTo(65_400 + 200 * 1.02);
    expect(deckTimeMs(0, 1500)).toBeCloseTo(65_400 + 250 * 1.02); // no pushes: held
    expect(deckTimeMs(1, 1500)).toBeNull();
  });

  it("stays where it is when the deck stops, and follows it when it goes back", () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(0);
    const at = (timeMs: number, over: object = {}, readMs = timeMs) =>
      useDjStore.getState().setDecks({
        connected: true,
        decks: [{ ...push().decks[0]!, timeMs, readMs, playing: true, rate: 1, ...over }, null]
      });
    useDjStore.setState({ decks: null });
    at(1000);
    now.mockReturnValue(80); // shown at 1080 by now
    at(1050, { rate: 0 });
    expect(deckTimeMs(0, 200)).toBe(1080);
    at(1050, { playing: false });
    expect(deckTimeMs(0, 900)).toBe(1080);
    at(1060); // plays on: slower until the deck has caught up, never back
    expect(deckTimeMs(0, 180)).toBeCloseTo(1080 + 100 * 0.9);
    at(1040, { playing: false }); // moved back by hand
    expect(deckTimeMs(0, 900)).toBe(1040);
    at(9000);
    expect(deckTimeMs(0, 80)).toBe(9000);
    now.mockRestore();
  });

  it("marks a deck song without a show as playing the generic look", () => {
    useDjStore.setState({ enabled: true });
    render(<DjDecks />);
    act(() => useDjStore.getState().setDecks(push()));
    expect(screen.getAllByText("generic")).toHaveLength(1);
    expect(screen.getByText("generic").title).toContain("Making the show of 7 failed: no phrases");
  });

  it("says under an empty song's title why its show could not be made", () => {
    const region = { id: "r" } as never;
    useWavesurferStore.setState({ ledRegions: {} });
    const { rerender } = render(<NoShowNote songId="7" />);
    expect(screen.getByText("Making the show of 7 failed: no phrases")).toBeInTheDocument();
    act(() => useWavesurferStore.setState({ ledRegions: { r: region } })); // the DJ makes one
    rerender(<NoShowNote songId="7" />);
    expect(screen.queryByText(/failed/)).not.toBeInTheDocument();
    rerender(<NoShowNote songId="8" />); // or where the generator doubts the show it made
    expect(screen.getByText(/^Check the arrangement at bar 5/)).toBeInTheDocument();
    act(() => useWavesurferStore.setState({ ledRegions: {} }));
  });
});
