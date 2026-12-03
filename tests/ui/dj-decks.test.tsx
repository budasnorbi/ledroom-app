/** @vitest-environment jsdom */
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

// tRPC hooks of the component, replaced by fakes (no backend in tests)
const trpcMock = vi.hoisted(() => ({
  djState: { data: undefined as unknown },
  mutate: vi.fn(),
  setCfx: vi.fn(),
  invalidate: vi.fn(),
  catalog: undefined as unknown,
  runBatch: vi.fn(async () => undefined)
}));
vi.mock("@render/utils/show-batch", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runBatch: trpcMock.runBatch
}));
vi.mock("@render/utils/trpc", async () =>
  (await import("./trpc-mock")).trpcModule({
    useUtils: () => ({
      djState: { invalidate: trpcMock.invalidate },
      ledRegionCounts: { invalidate: vi.fn() },
      listSongSettings: { invalidate: vi.fn() },
      client: { ledPlay: { mutate: vi.fn() } }
    }),
    djState: { useQuery: () => ({ data: trpcMock.djState.data }) },
    djSetEnabled: { useMutation: () => ({ mutate: trpcMock.mutate }) },
    djSetCfxTest: { useMutation: () => ({ mutate: trpcMock.setCfx }) },
    getSongsList: { useQuery: () => ({ data: [{ ID: "42", Title: "Opening Track" }] }) },
    // song 42 has a show, song 7 hasn't
    ledRegionCounts: { useQuery: () => ({ data: { "42": 12 } }) },
    wledListDevices: { useQuery: () => ({ data: [{ id: "dev" }] }) },
    wledGetCatalog: { useQuery: () => ({ data: trpcMock.catalog }) }
  })
);
vi.mock("@tanstack/react-query", async (actual) =>
  (await import("./trpc-mock")).reactQueryModule(await actual())
);

const { DjDecks } = await import("@render/components/DjDecks");
const { useDjStore, deckTimeMs } = await import("@render/store/dj.store");

const push = (over: Partial<DjDecksPush> = {}): DjDecksPush => ({
  connected: true,
  decks: [
    { songId: "42", timeMs: 65_400, bpm: 128, playing: false, fader: 0.75, rate: 1 },
    { songId: "7", timeMs: 1000, bpm: 124.5, playing: false, fader: 0, rate: 1 }
  ],
  ...over
});

describe("DjDecks", () => {
  let onDjDecks: ((s: DjDecksPush) => void) | undefined;

  beforeEach(() => {
    useDjStore.setState({ enabled: false, decks: null, receivedAt: 0 });
    trpcMock.djState.data = { enabled: false, connected: false, decks: [null, null] };
    trpcMock.mutate.mockReset();
    trpcMock.runBatch.mockClear();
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

  it("sets a test CFX value per deck, and back to the knob at the center", () => {
    trpcMock.djState.data = { enabled: true, connected: false, decks: [null, null] };
    render(<DjDecks />);
    act(() => onDjDecks!(push()));
    const knob = screen.getByLabelText("Deck 2 CFX (test)");
    fireEvent.change(knob, { target: { value: "-0.5" } });
    expect(trpcMock.setCfx).toHaveBeenLastCalledWith({ deck: 1, value: -0.5 });
    fireEvent.doubleClick(knob);
    expect(trpcMock.setCfx).toHaveBeenLastCalledWith({ deck: 1, value: null });
  });
});

describe("deckTimeMs (renderer)", () => {
  it("moves a playing deck on from when the push arrived, at its rate", () => {
    useDjStore.setState({ decks: push(), receivedAt: 1000 });
    useDjStore.setState({
      decks: { connected: true, decks: [{ ...push().decks[0]!, playing: true, rate: 1.02 }, null] }
    });
    expect(deckTimeMs(0, 1500)).toBeCloseTo(65_400 + 500 * 1.02);
    expect(deckTimeMs(1, 1500)).toBeNull();
  });

  it("marks a deck song without a show and makes one in the background, once", async () => {
    trpcMock.catalog = { effects: [], fxdata: [], palettes: [] };
    useDjStore.setState({ enabled: true });
    const { rerender } = render(<DjDecks />);
    act(() => useDjStore.getState().setDecks(push()));
    expect(screen.getAllByText("generic")).toHaveLength(1);
    expect(trpcMock.runBatch).toHaveBeenCalledTimes(1);
    expect(trpcMock.runBatch.mock.calls[0][0]).toMatchObject({ songIds: ["7"], useAi: false });
    await act(async () => undefined);
    act(() => useDjStore.getState().setDecks(push({ decks: [...push().decks].reverse() })));
    rerender(<DjDecks />);
    expect(trpcMock.runBatch).toHaveBeenCalledTimes(1);
  });
});
